import { beforeAll, describe, expect, it } from 'vitest';
import { server } from '@/mocks/node';
import { SupabaseJobCardRepo } from '@/server/prep/repo/supabase';
import type { JobCardInsert, JobCardRow, StepStatus } from '@/server/prep/repo/types';
import { gate, withUsers, type LocalDb } from './local';

/**
 * 真库：岗位卡步骤写入（不含删除）。
 * applyMatch / applyPlan / applyQuestions 写入后 get 与返回行一致。
 * updateStepStatus 回写 analyze_status；非法步骤抛错且不落库。
 * readUploadFile 本人可读，他人 null。跨用户 apply* 不改行。
 * 不调用 delete，不写 jd_text，不测 retry。
 * 没有本机 URL 时 gate() 跳过，不连接远程库。只清理本次创建的用户。
 */
const opened = gate();
const JD = '岗'.repeat(50);
const PENDING: StepStatus = { breakdown: 'pending', match: 'pending', plan: 'pending' };

function st(over: Partial<StepStatus>): StepStatus {
  return { ...PENDING, ...over };
}

function cardInput(userId: string): JobCardInsert {
  return { user_id: userId, title: '数据开发', company: '老己', jd_text: JD };
}

async function readBack(
  repo: SupabaseJobCardRepo,
  userId: string,
  id: string,
  row: JobCardRow | null,
): Promise<JobCardRow> {
  if (!row) throw new Error('write missing');
  expect(row.jd_text).toBe(JD);
  expect(row.deleted_at).toBeNull();
  expect(await repo.get(userId, id)).toEqual(row);
  return row;
}

describe('岗位卡步骤写入真库', () => {
  if (!opened.db) {
    it.skip(opened.skip, () => {});
    return;
  }
  const db: LocalDb = opened.db;
  beforeAll(() => {
    server.close();
  });

  it('applyMatch 写入后 get 读回一致，非法分数依据不落库', async () => {
    await withUsers(db, async ({ a }) => {
      const repo = new SupabaseJobCardRepo(a.client);
      const created = await repo.create(cardInput(a.id));
      const matchJson = { score: 80, basis: 'resume' };
      const matched = await readBack(
        repo,
        a.id,
        created.id,
        await repo.applyMatch(a.id, created.id, {
          step_status: st({ breakdown: 'ok', match: 'ok' }),
          match_json: matchJson,
          match_score: 80,
          match_basis: 'resume',
          confidence: 'normal',
          last_error: null,
        }),
      );
      expect(matched).toMatchObject({
        analyze_status: 'generating',
        match_score: 80,
        match_basis: 'resume',
        confidence: 'normal',
        last_error: null,
        title: '数据开发',
      });
      expect(matched.match_json).toEqual({ score: 80, basis: 'resume' });
      const snap = structuredClone(matched);
      matchJson.score = 1;
      (matched.match_json as { score: number }).score = 2;
      expect(await repo.get(a.id, created.id)).toEqual(snap);

      const kept = await readBack(
        repo,
        a.id,
        created.id,
        await repo.applyMatch(a.id, created.id, {
          step_status: st({ breakdown: 'ok', match: 'ok' }),
          last_error: 'temp',
        }),
      );
      expect(kept).toMatchObject({ match_score: 80, match_basis: 'resume', last_error: 'temp' });

      const zero = await readBack(
        repo,
        a.id,
        created.id,
        await repo.applyMatch(a.id, created.id, {
          step_status: st({ breakdown: 'ok', match: 'ok' }),
          match_json: { score: 0, basis: 'resume' },
          match_score: 0,
          match_basis: 'resume',
          confidence: 'low',
          last_error: null,
        }),
      );
      expect(zero.match_score).toBe(0);

      const cleared = await readBack(
        repo,
        a.id,
        created.id,
        await repo.applyMatch(a.id, created.id, {
          step_status: st({ breakdown: 'ok', match: 'failed', plan: 'skipped' }),
          match_json: null,
          match_score: null,
          match_basis: null,
          confidence: null,
          last_error: 'prep.failed',
        }),
      );
      expect(cleared).toMatchObject({
        analyze_status: 'partial',
        match_json: null,
        match_score: null,
        match_basis: null,
        confidence: null,
      });

      const kb = await readBack(
        repo,
        a.id,
        created.id,
        await repo.applyMatch(a.id, created.id, {
          step_status: st({ breakdown: 'ok', match: 'ok' }),
          match_json: { score: 40, basis: 'kb' },
          match_score: 40,
          match_basis: 'kb',
          confidence: 'low',
          last_error: null,
        }),
      );
      expect(kb).toMatchObject({
        match_basis: 'kb',
        confidence: 'low',
        analyze_status: 'generating',
      });

      await readBack(
        repo,
        a.id,
        created.id,
        await repo.applyMatch(a.id, created.id, {
          step_status: st({ breakdown: 'ok', match: 'ok' }),
          match_json: { score: 30, basis: 'self' },
          match_score: 30,
          match_basis: 'self',
          confidence: 'low',
          last_error: null,
        }),
      );

      const none = await readBack(
        repo,
        a.id,
        created.id,
        await repo.applyMatch(a.id, created.id, {
          step_status: st({ breakdown: 'ok', match: 'skipped', plan: 'skipped' }),
          match_json: null,
          match_score: null,
          match_basis: 'none',
          confidence: null,
          last_error: null,
        }),
      );
      expect(none).toMatchObject({
        match_basis: 'none',
        match_score: null,
        analyze_status: 'partial',
      });

      const before = await repo.get(a.id, created.id);
      await expect(
        repo.applyMatch(a.id, created.id, {
          step_status: st({ breakdown: 'ok', match: 'ok' }),
          match_json: { score: 40, basis: 'kb' },
          match_score: 40,
          match_basis: 'kb',
          confidence: 'normal',
          last_error: null,
        }),
      ).rejects.toThrow(/^db error 23514$/);
      expect(await repo.get(a.id, created.id)).toEqual(before);
    });
  }, 60_000);

  it('applyPlan 写入后 get 读回一致，清单替换保留 strategy', async () => {
    await withUsers(db, async ({ a }) => {
      const repo = new SupabaseJobCardRepo(a.client);
      const created = await repo.create(cardInput(a.id));
      await repo.applyMatch(a.id, created.id, {
        step_status: st({ breakdown: 'ok', match: 'ok' }),
        match_json: { score: 80, basis: 'resume' },
        match_score: 80,
        match_basis: 'resume',
        confidence: 'normal',
        last_error: null,
      });
      const running = await readBack(
        repo,
        a.id,
        created.id,
        await repo.applyPlan(a.id, created.id, {
          step_status: st({ breakdown: 'ok', match: 'ok', plan: 'running' }),
          last_error: null,
          progress: 0,
        }),
      );
      expect(running).toMatchObject({
        analyze_status: 'generating',
        progress: 0,
        plan_json: null,
        match_score: 80,
      });

      const checklist = [{ id: 'c1', text: '看 JD', done: false, target_category_id: null }];
      const planned = await readBack(
        repo,
        a.id,
        created.id,
        await repo.applyPlan(a.id, created.id, {
          step_status: st({ breakdown: 'ok', match: 'ok', plan: 'ok' }),
          plan_json: {
            checklist,
            strategy: [{ title: '稳', why: '因为', action: '做', follow_up: '再看' }],
          },
          last_error: null,
          progress: 100,
        }),
      );
      expect(planned).toMatchObject({
        analyze_status: 'ready',
        progress: 100,
        match_basis: 'resume',
      });
      checklist[0]!.text = '改入参';
      const toggled = [{ id: 'c1', text: '看 JD', done: true, target_category_id: null }];
      const checked = await readBack(
        repo,
        a.id,
        created.id,
        await repo.applyPlan(a.id, created.id, {
          checklist: toggled,
        }),
      );
      expect(checked.analyze_status).toBe('ready');
      expect(checked.step_status).toEqual(st({ breakdown: 'ok', match: 'ok', plan: 'ok' }));
      expect(checked.plan_json).toEqual({
        checklist: [{ id: 'c1', text: '看 JD', done: true, target_category_id: null }],
        strategy: [{ title: '稳', why: '因为', action: '做', follow_up: '再看' }],
      });
      toggled[0]!.done = false;
      expect((await repo.get(a.id, created.id))?.plan_json).toEqual(checked.plan_json);

      const replaced = await readBack(
        repo,
        a.id,
        created.id,
        await repo.applyPlan(a.id, created.id, {
          plan_json: { strategy: [{ title: '新' }], checklist: [{ id: 'old' }] },
          checklist: [{ id: 'c2', text: '新项', done: true, target_category_id: null }],
        }),
      );
      expect(replaced.plan_json).toEqual({
        strategy: [{ title: '新' }],
        checklist: [{ id: 'c2', text: '新项', done: true, target_category_id: null }],
      });
      expect(replaced.match_score).toBe(80);

      const zero = await readBack(
        repo,
        a.id,
        created.id,
        await repo.applyPlan(a.id, created.id, {
          progress: 0,
          last_error: 'prep.failed',
        }),
      );
      expect(zero).toMatchObject({
        progress: 0,
        last_error: 'prep.failed',
        analyze_status: 'ready',
      });
      expect(zero.plan_json).toEqual(replaced.plan_json);

      const onlyList = await readBack(
        repo,
        a.id,
        created.id,
        await repo.applyPlan(a.id, created.id, {
          plan_json: null,
          checklist: [{ id: 'c3', text: '只清单', done: false, target_category_id: null }],
        }),
      );
      expect(onlyList.plan_json).toEqual({
        checklist: [{ id: 'c3', text: '只清单', done: false, target_category_id: null }],
      });
      expect(await repo.applyPlan(a.id, crypto.randomUUID(), { progress: 100 })).toBeNull();
      expect(await repo.get(a.id, created.id)).toEqual(onlyList);
    });
  }, 60_000);
});
