import { describe, expect, it } from 'vitest';
import { jdLengthIssue } from '@/lib/prep/progress';
import { MemoryJobCardRepo } from '@/server/prep/repo/memory';
import {
  JOB_CARD_COLUMNS,
  JOB_CARDS_MAX,
  JobCardConstraintError,
  JobCardLimitError,
  type JobCardInsert,
  type StepStatus,
} from '@/server/prep/repo/types';

const USER = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const FILE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function repo() {
  let t = Date.parse('2026-10-27T00:00:00.000Z');
  return new MemoryJobCardRepo(() => new Date((t += 1000)));
}

function insert(over: Partial<JobCardInsert> = {}): JobCardInsert {
  return { user_id: USER, title: '数据开发', jd_text: '岗'.repeat(50), ...over };
}

describe('job_card 内存仓库', () => {
  it('AC-09-1 JD 49 字拦截，50 字与 20000 字可写入；标题公司自述按 0002 长度拦截', async () => {
    const db = repo();
    const reject = (over: Partial<JobCardInsert>, field: string, reason: string) =>
      expect(db.create(insert(over))).rejects.toMatchObject({ field, reason });
    await reject({ jd_text: '岗'.repeat(49) }, 'jd_text', 'too_short');
    await reject({ jd_text: '岗'.repeat(20_001) }, 'jd_text', 'too_long');
    await reject({ jd_text: '😀'.repeat(49) }, 'jd_text', 'too_short');
    await reject({ title: '' }, 'title', 'too_short');
    await reject({ title: '题'.repeat(51) }, 'title', 'too_long');
    await reject({ company: '司'.repeat(51) }, 'company', 'too_long');
    await reject({ self_intro: '我'.repeat(501) }, 'self_intro', 'too_long');
    await reject(
      { config_snapshot: [] as unknown as Record<string, unknown> },
      'config_snapshot',
      'invalid',
    );
    const row = await db.create(
      insert({
        jd_text: '岗'.repeat(20_000),
        title: '题'.repeat(50),
        company: '司'.repeat(50),
        self_intro: '我'.repeat(500),
      }),
    );
    expect([...row.jd_text].length).toBe(20_000);
    expect(row.title).toHaveLength(50);
    const byPoint = await db.create(insert({ jd_text: '😀'.repeat(50), title: '码点' }));
    expect([...byPoint.jd_text].length).toBe(50);
    await expect(db.create(insert({ jd_text: 'x'.repeat(49) }))).rejects.toBeInstanceOf(
      JobCardConstraintError,
    );
  });

  it('AC-09-36 已有 50 张再新建被拦截，其他用户不受影响；传入 cardsMax 立即生效', async () => {
    const db = repo();
    for (let i = 0; i < JOB_CARDS_MAX; i++) await db.create(insert({ title: `卡${i}` }));
    await expect(db.create(insert({ title: '第51张' }))).rejects.toMatchObject({
      name: 'JobCardLimitError',
      key: 'job_cards',
      limit: 50,
    });
    await expect(db.create(insert({ title: '第51张' }))).rejects.toBeInstanceOf(JobCardLimitError);
    expect((await db.create(insert({ user_id: OTHER, title: '别人' }))).user_id).toBe(OTHER);
    expect(await db.list(USER)).toHaveLength(50);
    const tight = repo();
    await tight.create(insert(), 1);
    await expect(tight.create(insert({ title: '第二张' }), 1)).rejects.toMatchObject({ limit: 1 });
    expect((await tight.create(insert({ title: '放宽后' }), 2)).title).toBe('放宽后');
  });

  it('AC-09-39 删除后不可见且张数减一，满额可以再新建；第二次删除返回 null', async () => {
    const db = repo();
    const first = await db.create(insert({ title: '先建' }));
    for (let i = 1; i < JOB_CARDS_MAX; i++) await db.create(insert({ title: `卡${i}` }));
    await expect(db.create(insert({ title: '满了' }))).rejects.toBeInstanceOf(JobCardLimitError);
    expect((await db.delete(USER, first.id))?.deleted_at).toBeTruthy();
    expect(await db.get(USER, first.id)).toBeNull();
    expect(await db.list(USER)).toHaveLength(49);
    expect((await db.create(insert({ title: '删后重建' }))).id).not.toBe(first.id);
    expect(await db.delete(USER, first.id)).toBeNull();
  });

  it('AC-09-39 删卡清空本卡副本和生成结果，共享同一简历的另一张卡不动', async () => {
    const db = repo();
    const snapshot = '脱敏后的简历正文';
    const a = await db.create(
      insert({ resume_file_id: FILE, resume_snapshot: snapshot, self_intro: '自述' }),
    );
    const b = await db.create(
      insert({ title: '卡B', resume_file_id: FILE, resume_snapshot: snapshot }),
    );
    const stored = db.rows.get(a.id)!;
    stored.breakdown_json = { summary: '拆解' };
    stored.match_json = { score: 80 };
    stored.plan_json = { checklist: [] };
    stored.questions_json = [{ id: 'q1' }];
    stored.match_score = 80;
    stored.match_basis = 'resume';
    stored.confidence = 'normal';
    stored.last_error = 'err';
    const returned = (await db.get(USER, a.id))!;
    returned.self_intro = '改返回值';
    expect((await db.get(USER, a.id))!.self_intro).toBe('自述');
    const deleted = (await db.delete(USER, a.id))!;
    expect(deleted.resume_snapshot).toBeNull();
    expect(deleted.self_intro).toBeNull();
    expect(deleted.breakdown_json).toBeNull();
    expect(deleted.match_json).toBeNull();
    expect(deleted.plan_json).toBeNull();
    expect(deleted.questions_json).toBeNull();
    expect(deleted.match_score).toBeNull();
    expect(deleted.match_basis).toBeNull();
    expect(deleted.confidence).toBeNull();
    expect(deleted.last_error).toBeNull();
    expect(deleted.resume_file_id).toBe(FILE);
    const kept = (await db.get(USER, b.id))!;
    expect(kept.resume_snapshot).toBe(snapshot);
    expect(kept.resume_file_id).toBe(FILE);
    expect(kept.deleted_at).toBeNull();
  });

  it('跨用户 get 返回 null，list、改步骤和删除都不碰到别人的卡', async () => {
    const db = repo();
    const card = await db.create(insert({ company: '示例公司' }));
    const failed: StepStatus = { breakdown: 'failed', match: 'skipped', plan: 'skipped' };
    expect(await db.get(OTHER, card.id)).toBeNull();
    expect(await db.list(OTHER)).toEqual([]);
    expect(await db.updateStepStatus(OTHER, card.id, failed)).toBeNull();
    expect(await db.delete(OTHER, card.id)).toBeNull();
    const still = (await db.get(USER, card.id))!;
    expect(still.step_status).toEqual({ breakdown: 'pending', match: 'pending', plan: 'pending' });
    expect(still.company).toBe('示例公司');
    expect(still.deleted_at).toBeNull();
    expect(await db.get(USER, crypto.randomUUID())).toBeNull();
    expect(await db.updateStepStatus(USER, crypto.randomUUID(), still.step_status)).toBeNull();
  });

  it('更新步骤状态时回写 analyze_status，非法步骤不落库', async () => {
    const db = repo();
    const card = await db.create(insert());
    const step = async (status: StepStatus) => db.updateStepStatus(USER, card.id, status);
    expect(
      (await step({ breakdown: 'running', match: 'pending', plan: 'pending' }))!.analyze_status,
    ).toBe('generating');
    const ready = await step({ breakdown: 'ok', match: 'ok', plan: 'ok' });
    expect(ready!.analyze_status).toBe('ready');
    expect(ready!.updated_at >= card.updated_at).toBe(true);
    expect(
      (await step({ breakdown: 'ok', match: 'failed', plan: 'skipped' }))!.analyze_status,
    ).toBe('partial');
    expect(
      (await step({ breakdown: 'failed', match: 'skipped', plan: 'skipped' }))!.analyze_status,
    ).toBe('failed');
    const bad = {
      breakdown: 'skipped',
      match: 'pending',
      plan: 'pending',
    } as unknown as StepStatus;
    await expect(db.updateStepStatus(USER, card.id, bad)).rejects.toMatchObject({
      field: 'step_status',
      reason: 'invalid',
    });
    expect((await db.get(USER, card.id))!.analyze_status).toBe('failed');
  });

  it('建卡行含 0002 全部列和表默认值', async () => {
    const db = repo();
    const row = await db.create(
      insert({
        company: '老己',
        jd_file_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        resume_snapshot: '副本',
        config_snapshot: { job_cards_max: 50 },
      }),
    );
    expect(Object.keys(row).sort()).toEqual([...JOB_CARD_COLUMNS].sort());
    expect(row.j14_free_regen_used).toBe(false);
    expect(row.step_status).toEqual({ breakdown: 'pending', match: 'pending', plan: 'pending' });
    expect(row.analyze_status).toBe('none');
    expect(row.questions_status).toBe('none');
    expect(row.generic_questions).toBe(false);
    expect(row.progress).toBe(0);
    expect(row.stale).toBe(false);
    expect(row.last_error).toBeNull();
    expect(row.match_basis).toBeNull();
    expect(row.deleted_at).toBeNull();
    expect(row.config_snapshot).toEqual({ job_cards_max: 50 });
    expect(row.created_at).toBe(row.updated_at);
    row.config_snapshot!.job_cards_max = 1;
    expect((await db.get(USER, row.id))!.config_snapshot).toEqual({ job_cards_max: 50 });
  });

  it('AC-09-39 列表只含本人未删除的卡，按 updated_at 倒序', async () => {
    const db = repo();
    const a = await db.create(insert({ title: '甲' }));
    const b = await db.create(insert({ title: '乙' }));
    await db.create(insert({ user_id: OTHER, title: '丙' }));
    await db.updateStepStatus(USER, a.id, {
      breakdown: 'running',
      match: 'pending',
      plan: 'pending',
    });
    await db.delete(USER, b.id);
    expect((await db.list(USER)).map((row) => row.id)).toEqual([a.id]);
    await db.create(insert({ title: '丁' }));
    expect((await db.list(USER)).map((row) => row.title)).toEqual(['丁', '甲']);
  });

  // DEFECT: PRD AC-09-39 要求删卡时 JD 一并删除。0002 jd_text 非空且长度为 50–20000，
  // 软删行不能把 JD 写成空。本库按 schema 保留 jd_text，get/list 不再返回该行。
  it.fails('DEFECT: AC-09-39 软删后行内 jd_text 应被清空', async () => {
    const db = repo();
    const card = await db.create(insert());
    expect((await db.delete(USER, card.id))!.jd_text).toBeNull();
  });

  // DEFECT: lib/prep/progress.ts 的 jdLengthIssue 按 UTF-16 码元计。
  // 25 个 emoji 是 25 个码点、50 个码元。0002 char_length 应拦截，前端当成 50 字放行。
  it.fails('DEFECT: AC-09-1 jdLengthIssue 把 25 个 emoji 当成 50 字放行', () => {
    expect(jdLengthIssue('😀'.repeat(25))).toBe('short');
  });
});
