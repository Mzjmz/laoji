/**
 * 卡级 redact_status / redact_fail_reason 经 SupabaseJobCardRepo 写进本地 job_card，
 * 再用服务角色按列读回。不打远程库。不打印密钥。只删本用例插入的行。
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
  redact_status: string | null;
  redact_fail_reason: string | null;
  resume_file_id: string | null;
  resume_snapshot: string | null;
  j14_free_regen_used: boolean;
};

type Edit = Parameters<SupabaseJobCardRepo['writeEdit']>[2];

function edit(
  row: JobCardRow,
  redact_status: CardRedactStatus,
  redact_fail_reason: CardRedactFailReason,
  resume_file_id: string | null,
  resume_snapshot: string | null,
): Edit {
  return {
    title: row.title,
    company: row.company,
    jd_text: row.jd_text,
    jd_file_id: row.jd_file_id,
    resume_file_id,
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
    .select('redact_status,redact_fail_reason,resume_file_id,resume_snapshot,j14_free_regen_used')
    .eq('id', id)
    .single();
  if (row.error || !row.data) throw new Error(`job_card ${row.error?.code ?? 'missing'}`);
  return row.data as Stored;
}

/**
 * 0003 resume_delete 只清文件正文并把 job_card.resume_file_id 置空。
 * 当前角色不能执行该函数时，删 upload_file 行。外键 on delete set null，列允许。
 */
async function dropResume(
  admin: SupabaseClient,
  userId: string,
  fileId: string,
): Promise<'kept' | 'removed'> {
  const dropped = await admin.rpc('resume_delete', { p_user: userId, p_file: fileId });
  if (!dropped.error && dropped.data === true) return 'kept';
  if (!dropped.error && dropped.data === false) throw new Error('resume_delete false');
  const removed = await admin.from('upload_file').delete().eq('id', fileId).select('id');
  if (removed.error || !removed.data?.length) {
    throw new Error(`resume delete ${removed.error?.code ?? 'none'}`);
  }
  return 'removed';
}

describe('job_card 卡级脱敏列落在本地库', () => {
  if (!opened.db) {
    it.skip(opened.skip, () => {});
    return;
  }
  const db: LocalDb = opened.db;
  beforeAll(() => {
    server.close();
  });

  it('默认 null，写入 ok 与 failed 加原因后能从列读回，删简历后仍在', async () => {
    const admin = serviceClient(db);
    const user = await signIn(db, admin, 'cardredact');
    const repo = new SupabaseJobCardRepo(admin);
    const cardIds: string[] = [];
    let fileId: string | null = null;
    try {
      const created = await repo.create({ user_id: user.id, title: '脱敏列', jd_text: JD });
      cardIds.push(created.id);
      expect(await columns(admin, created.id)).toMatchObject({
        redact_status: null,
        redact_fail_reason: null,
        resume_file_id: null,
        j14_free_regen_used: false,
      });

      const ok = await repo.writeEdit(user.id, created.id, edit(created, 'ok', null, null, null));
      if (!ok) throw new Error('write ok missing');
      expect(await columns(admin, created.id)).toMatchObject({
        redact_status: 'ok',
        redact_fail_reason: null,
        j14_free_regen_used: false,
      });

      const failed = await repo.writeEdit(
        user.id,
        created.id,
        edit(ok, 'failed', 'strong_rule_hit', null, null),
      );
      if (!failed) throw new Error('write failed missing');
      expect(await columns(admin, created.id)).toMatchObject({
        redact_status: 'failed',
        redact_fail_reason: 'strong_rule_hit',
        j14_free_regen_used: false,
      });

      const inserted = await repo.create({
        user_id: user.id,
        title: '建卡即失败',
        jd_text: JD,
        redact_status: 'failed',
        redact_fail_reason: 'timeout',
      });
      cardIds.push(inserted.id);
      expect(await columns(admin, inserted.id)).toMatchObject({
        redact_status: 'failed',
        redact_fail_reason: 'timeout',
        j14_free_regen_used: false,
      });

      const file = await admin
        .from('upload_file')
        .insert({
          user_id: user.id,
          purpose: 'resume',
          filename: 'resume.pdf',
          mime: 'application/pdf',
          size: 12,
          storage_key: `${user.id}/${crypto.randomUUID()}.pdf`,
          parse_status: 'done',
          redact_status: 'ok',
          resume_text_redacted: SNAP,
          extracted_text: null,
        })
        .select('id')
        .single();
      if (file.error || !file.data) throw new Error(`upload_file ${file.error?.code ?? 'missing'}`);
      const resumeId = file.data.id;
      fileId = resumeId;

      const linked = await repo.writeEdit(
        user.id,
        created.id,
        edit(failed, 'failed', 'model_error', resumeId, SNAP),
      );
      if (!linked) throw new Error('link missing');
      expect(await columns(admin, created.id)).toMatchObject({
        redact_status: 'failed',
        redact_fail_reason: 'model_error',
        resume_file_id: resumeId,
        resume_snapshot: SNAP,
        j14_free_regen_used: false,
      });

      const dropped = await dropResume(admin, user.id, resumeId);
      if (dropped === 'removed') fileId = null;
      expect(await columns(admin, created.id)).toMatchObject({
        redact_status: 'failed',
        redact_fail_reason: 'model_error',
        resume_file_id: null,
        resume_snapshot: SNAP,
        j14_free_regen_used: false,
      });
    } finally {
      if (fileId) await admin.from('upload_file').delete().eq('id', fileId);
      for (const id of cardIds) await admin.from('job_card').delete().eq('id', id);
      await admin.auth.admin.deleteUser(user.id);
    }
  }, 30_000);
});
