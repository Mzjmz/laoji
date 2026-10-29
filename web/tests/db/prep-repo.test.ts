import { beforeAll, describe, expect, it } from 'vitest';
import { server } from '@/mocks/node';
import { admitPrepGenerate, type PrepReservation } from '@/server/prep/pipeline';
import { SupabaseJobCardRepo } from '@/server/prep/repo/supabase';
import { JobCardLimitError, type JobCardInsert } from '@/server/prep/repo/types';
import { SupabasePrepReservationRepo } from '@/server/prep/reservation-supabase';
import { gate, withUsers, type LocalDb } from './local';

/**
 * 真库：SupabaseJobCardRepo 增改查、50 张上限、两个登录用户的 RLS。
 * 软删写 null 到 jd_text：需 0020 放宽已软删行的约束，0020 执行前 it.skip。
 * SupabasePrepReservationRepo：预扣后结算一次、重复结算不改行、预扣后释放、超日额拒绝。
 * 没有本机 URL 时 gate() 跳过，不连接远程库。只清理本次创建的用户（级联删掉其行）。
 */
const opened = gate();
const JD = '岗'.repeat(50);
const DAY = '2026-10-28';
const LIMIT = 2;

function cardInput(userId: string, title = '数据开发'): JobCardInsert {
  return { user_id: userId, title, company: '老己', jd_text: JD };
}

function leaseOf(row: PrepReservation): string {
  const token = (row as PrepReservation & { lease_token?: string }).lease_token;
  if (!token) throw new Error('lease_token missing');
  return token;
}

function admit(userId: string, jobCardId: string, taskId: string, limit: number) {
  return {
    userId,
    jobCardId,
    kind: 'jobprep_daily' as const,
    taskId,
    quotaDate: DAY,
    limit,
  };
}

describe('岗位卡仓库与配额预留真库', () => {
  if (!opened.db) {
    it.skip(opened.skip, () => {});
    return;
  }
  const db: LocalDb = opened.db;
  beforeAll(() => {
    server.close();
  });

  it('增改查，用户 B 的 JWT 看不到也改不了用户 A 的岗位卡', async () => {
    await withUsers(db, async ({ a, b }) => {
      const repoA = new SupabaseJobCardRepo(a.client);
      const repoB = new SupabaseJobCardRepo(b.client);
      const created = await repoA.create(cardInput(a.id));
      expect(created).toMatchObject({
        user_id: a.id,
        title: '数据开发',
        company: '老己',
        jd_text: JD,
        analyze_status: 'none',
        deleted_at: null,
        stale: false,
      });
      const other = await repoA.create(cardInput(a.id, '第二张'));
      const edited = await repoA.writeEdit(a.id, created.id, {
        title: '改过的标题',
        company: '新公司',
        jd_text: '岗'.repeat(60),
        jd_file_id: null,
        resume_file_id: null,
        resume_snapshot: '副本',
        self_intro: '自述',
        stale: true,
        redact_status: null,
        redact_fail_reason: null,
        updated_at: created.updated_at,
      });
      expect(edited).toMatchObject({
        id: created.id,
        title: '改过的标题',
        company: '新公司',
        self_intro: '自述',
        resume_snapshot: '副本',
        stale: true,
      });
      expect([...(edited?.jd_text ?? '')].length).toBe(60);
      const stepped = await repoA.updateStepStatus(a.id, created.id, {
        breakdown: 'ok',
        match: 'failed',
        plan: 'skipped',
      });
      expect(stepped?.analyze_status).toBe('partial');
      const listed = await repoA.list(a.id);
      expect(listed.map((row) => row.id)).toEqual([created.id, other.id]);
      expect(await repoA.get(a.id, created.id)).toMatchObject({
        title: '改过的标题',
        analyze_status: 'partial',
      });

      expect(await repoB.get(b.id, created.id)).toBeNull();
      expect(await repoB.get(a.id, created.id)).toBeNull();
      expect(await repoB.list(a.id)).toEqual([]);
      expect(await repoB.list(b.id)).toEqual([]);
      expect(
        await repoB.writeEdit(a.id, created.id, {
          title: '被改',
          company: null,
          jd_text: JD,
          jd_file_id: null,
          resume_file_id: null,
          resume_snapshot: null,
          self_intro: null,
          stale: false,
          redact_status: null,
          redact_fail_reason: null,
          updated_at: created.updated_at,
        }),
      ).toBeNull();
      expect(
        await repoB.updateStepStatus(b.id, created.id, {
          breakdown: 'failed',
          match: 'skipped',
          plan: 'skipped',
        }),
      ).toBeNull();
      expect(await repoB.delete(a.id, created.id)).toBeNull();
      expect(await repoB.delete(b.id, created.id)).toBeNull();
      const raw = await b.client.from('job_card').select('id').eq('id', created.id);
      expect(raw.error).toBeNull();
      expect(raw.data).toEqual([]);
      await expect(repoB.create(cardInput(a.id, '偷卡'))).rejects.toThrow(/^db error 42501$/);
      const kept = await repoA.get(a.id, created.id);
      expect(kept).toMatchObject({
        title: '改过的标题',
        company: '新公司',
        analyze_status: 'partial',
        deleted_at: null,
      });
      expect(await repoA.get(a.id, other.id)).toMatchObject({ title: '第二张', deleted_at: null });
    });
  }, 60_000);

  // T38-01: 0002 的 jd_text 是 NOT NULL + check 50-20000，软删写 null 时真库 23502。
  // 0020（仅文件，未执行）放宽已软删行；0020 在本地库执行后把 it.skip 改为 it。
  it.skip(
    'T38-01: 软删把 jd_text 清空后行已软删（waits 0020）',
    async () => {
      await withUsers(db, async ({ a }) => {
        const repo = new SupabaseJobCardRepo(a.client);
        const kept = await repo.create(cardInput(a.id, '留下'));
        const created = await repo.create(cardInput(a.id, '待删'));
        const filled = await repo.applyBreakdown(a.id, created.id, {
          step_status: { breakdown: 'ok', match: 'pending', plan: 'pending' },
          breakdown_json: { summary: '拆解' },
          last_error: null,
        });
        expect(filled?.breakdown_json).toEqual({ summary: '拆解' });
        const deleted = await repo.delete(a.id, created.id);
        expect(deleted?.deleted_at).toBeTruthy();
        expect(deleted?.title).toBe('待删');
        expect(deleted?.jd_text).toBeNull();
        expect(deleted?.resume_snapshot).toBeNull();
        expect(deleted?.self_intro).toBeNull();
        expect(deleted?.breakdown_json).toBeNull();
        expect(await repo.get(a.id, created.id)).toBeNull();
        expect((await repo.list(a.id)).map((row) => row.id)).toEqual([kept.id]);
        expect(await repo.delete(a.id, created.id)).toBeNull();
        const again = await repo.create(cardInput(a.id, '删后重建'));
        expect(again.id).not.toBe(created.id);
      });
    },
    60_000,
  );

  it('满 50 张再新建被拒绝，另一用户仍可新建', async () => {
    await withUsers(db, async ({ a, b }) => {
      const repoA = new SupabaseJobCardRepo(a.client);
      const repoB = new SupabaseJobCardRepo(b.client);
      for (let i = 0; i < 50; i += 1) {
        await repoA.create(cardInput(a.id, `卡${i}`));
      }
      await expect(repoA.create(cardInput(a.id, '第51张'))).rejects.toBeInstanceOf(
        JobCardLimitError,
      );
      await expect(repoA.create(cardInput(a.id, '第51张'))).rejects.toMatchObject({
        name: 'JobCardLimitError',
        key: 'job_cards',
        limit: 50,
      });
      expect(await repoA.list(a.id)).toHaveLength(50);
      const foreign = await repoB.create(cardInput(b.id, '别人的卡'));
      expect(foreign.user_id).toBe(b.id);
      expect((await repoA.list(a.id)).every((row) => row.user_id === a.id)).toBe(true);
      expect(await repoB.list(b.id)).toEqual([expect.objectContaining({ id: foreign.id })]);
      expect(await repoA.list(b.id)).toEqual([]);
      expect(await repoB.get(b.id, (await repoA.list(a.id))[0]!.id)).toBeNull();
    });
  }, 120_000);

  it('预扣后结算一次，重复结算不改已结算行，用户 B 读不到', async () => {
    await withUsers(db, async ({ admin, a, b }) => {
      const cards = new SupabaseJobCardRepo(a.client);
      const card = await cards.create(cardInput(a.id));
      const repo = new SupabasePrepReservationRepo(admin);
      const admitted = await admitPrepGenerate(repo, admit(a.id, card.id, 'once', 10));
      expect(admitted).toMatchObject({ reused: false, regenerated: false });
      expect(admitted.reservation.status).toBe('reserved');
      const lease = leaseOf(admitted.reservation);
      expect(await repo.tally(a.id, DAY, 'jobprep_daily')).toEqual({ used: 0, reserved: 1 });
      const hidden = await b.client
        .from('quota_reservation')
        .select('id')
        .eq('id', admitted.reservation.id);
      expect(hidden.error).toBeNull();
      expect(hidden.data).toEqual([]);
      expect(
        await new SupabasePrepReservationRepo(b.client).findByIdem(admitted.reservation.idem_key),
      ).toBeNull();
      expect(await repo.readReserved(b.id, 'jobprep_daily', card.id)).toBeNull();
      const now = new Date().toISOString();
      await expect(
        new SupabasePrepReservationRepo(b.client).settle(a.id, admitted.reservation.id, lease, now),
      ).rejects.toThrow(/^db error 42501$/);
      expect(await repo.settle(b.id, admitted.reservation.id, lease, now)).toBe(false);
      expect(await repo.settle(a.id, admitted.reservation.id, lease, now)).toBe(true);
      expect(await repo.settle(a.id, admitted.reservation.id, lease, now)).toBe(false);
      expect(await repo.findByIdem(admitted.reservation.idem_key)).toMatchObject({
        status: 'settled',
      });
      expect(await repo.tally(a.id, DAY, 'jobprep_daily')).toEqual({ used: 1, reserved: 0 });
      expect(await repo.readReserved(a.id, 'jobprep_daily', card.id)).toBeNull();
    });
  }, 60_000);

  it('预扣后释放，次数回到零，再次释放不再改行', async () => {
    await withUsers(db, async ({ admin, a }) => {
      const cards = new SupabaseJobCardRepo(a.client);
      const card = await cards.create(cardInput(a.id));
      const repo = new SupabasePrepReservationRepo(admin);
      const admitted = await admitPrepGenerate(repo, admit(a.id, card.id, 'rel', 10));
      const now = new Date().toISOString();
      expect(
        await repo.release(
          a.id,
          admitted.reservation.id,
          leaseOf(admitted.reservation),
          'step1_failed',
          now,
        ),
      ).toBe(true);
      expect(
        await repo.release(
          a.id,
          admitted.reservation.id,
          leaseOf(admitted.reservation),
          'failed',
          now,
        ),
      ).toBe(false);
      expect(await repo.findByIdem(admitted.reservation.idem_key)).toMatchObject({
        status: 'released',
        release_reason: 'step1_failed',
      });
      expect(await repo.tally(a.id, DAY, 'jobprep_daily')).toEqual({ used: 0, reserved: 0 });
    });
  }, 60_000);

  it('已结算达到日额后再预扣被拒绝，且不插入新行', async () => {
    await withUsers(db, async ({ admin, a }) => {
      const cards = new SupabaseJobCardRepo(a.client);
      const card = await cards.create(cardInput(a.id));
      const repo = new SupabasePrepReservationRepo(admin);
      for (let i = 0; i < LIMIT; i += 1) {
        const row = await repo.insert({
          id: crypto.randomUUID(),
          user_id: a.id,
          job_card_id: card.id,
          kind: 'jobprep_daily',
          task_id: `used-${i}`,
          idem_key: `jobprep_daily:${card.id}:used-${i}`,
          status: 'settled',
          phase: 'running',
          quota_date: DAY,
          release_reason: null,
        });
        expect(row.status).toBe('settled');
      }
      await expect(
        admitPrepGenerate(repo, admit(a.id, card.id, 'over', LIMIT)),
      ).rejects.toMatchObject({
        code: 'QUOTA_EXCEEDED',
        status: 429,
        details: { key: 'jobprep_daily', limit: LIMIT, remaining: 0 },
      });
      expect(await repo.findByIdem(`jobprep_daily:${card.id}:over`)).toBeNull();
      expect(await repo.tally(a.id, DAY, 'jobprep_daily')).toEqual({ used: LIMIT, reserved: 0 });
      const under = await admitPrepGenerate(repo, admit(a.id, card.id, 'under', LIMIT + 1));
      expect(under.reservation.status).toBe('reserved');
      expect(await repo.tally(a.id, DAY, 'jobprep_daily')).toEqual({ used: LIMIT, reserved: 1 });
    });
  }, 60_000);
});
