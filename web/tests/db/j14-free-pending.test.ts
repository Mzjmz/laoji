/**
 * 本地 job_card.j14_free_pending。条件 UPDATE 只让 pending 且未使用的本卡抢到。
 * 不打远程库。不打印密钥。只删本用例插入的行。
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { beforeAll, describe, expect, it } from 'vitest';
import { server } from '@/mocks/node';
import { SupabaseJobCardRepo } from '@/server/prep/repo/supabase';
import type { CardRedactFailReason, CardRedactStatus, JobCardRow } from '@/server/prep/repo/types';
import { gate, serviceClient, signIn, type LocalDb } from './local';

const opened = gate();
const JD = '岗'.repeat(50);
const SNAP = '熟悉 Java 并发与 JVM 调优，负责过交易链路。';

type Stored = {
  j14_free_pending: boolean;
  j14_free_regen_used: boolean;
  analyze_status: string;
  redact_status: string | null;
  deleted_at: string | null;
};

function edit(
  row: JobCardRow,
  redact_status: CardRedactStatus,
  redact_fail_reason: CardRedactFailReason,
  resume_snapshot: string | null,
) {
  return {
    title: row.title,
    company: row.company,
    jd_text: row.jd_text,
    jd_file_id: row.jd_file_id,
    resume_file_id: row.resume_file_id,
    resume_snapshot,
    self_intro: row.self_intro,
    stale: row.stale,
    updated_at: row.updated_at,
    redact_status,
    redact_fail_reason,
  };
}

async function columns(admin: SupabaseClient, id: string): Promise<Stored> {
  const row = await admin
    .from('job_card')
    .select(
      'j14_free_pending,j14_free_regen_used,analyze_status,redact_status,deleted_at',
    )
    .eq('id', id)
    .single();
  if (row.error || !row.data) throw new Error(`job_card ${row.error?.code ?? 'missing'}`);
  return row.data as Stored;
}

describe('job_card.j14_free_pending 落在本地库', () => {
  if (!opened.db) {
    it.skip(opened.skip, () => {});
    return;
  }
  const db: LocalDb = opened.db;
  beforeAll(() => {
    server.close();
  });

  it('默认 false；failed 再换成有快照的 ok 才 pending；条件领取只成功一次', async () => {
    const admin = serviceClient(db);
    const user = await signIn(db, admin, 'j14pending');
    const repo = new SupabaseJobCardRepo(admin);
    const cardIds: string[] = [];
    try {
      const created = await repo.create({ user_id: user.id, title: '免费位', jd_text: JD });
      cardIds.push(created.id);
      expect(await columns(admin, created.id)).toMatchObject({
        j14_free_pending: false,
        j14_free_regen_used: false,
      });

      const ordinary = await repo.writeEdit(user.id, created.id, edit(created, 'ok', null, SNAP));
      if (!ordinary) throw new Error('ordinary missing');
      expect(await columns(admin, created.id)).toMatchObject({
        j14_free_pending: false,
        redact_status: 'ok',
      });

      const failed = await repo.writeEdit(
        user.id,
        created.id,
        edit(ordinary, 'failed', 'strong_rule_hit', SNAP),
      );
      if (!failed) throw new Error('failed missing');
      expect((await columns(admin, created.id)).j14_free_pending).toBe(false);

      const granted = await repo.writeEdit(user.id, created.id, edit(failed, 'ok', null, SNAP));
      if (!granted) throw new Error('grant missing');
      expect(await columns(admin, created.id)).toMatchObject({
        j14_free_pending: true,
        j14_free_regen_used: false,
        redact_status: 'ok',
        analyze_status: 'none',
      });

      expect(await repo.claimJ14FreeRegen(user.id, created.id)).toBe(true);
      expect(await columns(admin, created.id)).toMatchObject({
        j14_free_pending: false,
        j14_free_regen_used: true,
        analyze_status: 'generating',
      });
      expect(await repo.claimJ14FreeRegen(user.id, created.id)).toBe(false);
      expect(await columns(admin, created.id)).toMatchObject({
        j14_free_pending: false,
        j14_free_regen_used: true,
        analyze_status: 'generating',
      });
    } finally {
      for (const id of cardIds) await admin.from('job_card').delete().eq('id', id);
      await admin.auth.admin.deleteUser(user.id);
    }
  }, 30_000);

  it('跨用户和软删的条件更新匹配 0 行，标志保持原样', async () => {
    const admin = serviceClient(db);
    const owner = await signIn(db, admin, 'j14owner');
    const other = await signIn(db, admin, 'j14other');
    const repo = new SupabaseJobCardRepo(admin);
    const cardIds: string[] = [];
    try {
      const created = await repo.create({ user_id: owner.id, title: '别人的卡', jd_text: JD });
      cardIds.push(created.id);
      const failed = await repo.writeEdit(
        owner.id,
        created.id,
        edit(created, 'failed', 'timeout', null),
      );
      if (!failed) throw new Error('failed missing');
      const granted = await repo.writeEdit(owner.id, created.id, edit(failed, 'ok', null, SNAP));
      if (!granted) throw new Error('grant missing');

      expect(await repo.claimJ14FreeRegen(other.id, created.id)).toBe(false);
      expect(await columns(admin, created.id)).toMatchObject({
        j14_free_pending: true,
        j14_free_regen_used: false,
        analyze_status: 'none',
        deleted_at: null,
      });

      const removed = await repo.delete(owner.id, created.id);
      if (!removed) throw new Error('delete missing');
      expect(await repo.claimJ14FreeRegen(owner.id, created.id)).toBe(false);
      expect(await columns(admin, created.id)).toMatchObject({
        j14_free_pending: true,
        j14_free_regen_used: false,
        analyze_status: 'none',
      });
      expect((await columns(admin, created.id)).deleted_at).not.toBeNull();
    } finally {
      for (const id of cardIds) await admin.from('job_card').delete().eq('id', id);
      await admin.auth.admin.deleteUser(other.id);
      await admin.auth.admin.deleteUser(owner.id);
    }
  }, 30_000);
});
