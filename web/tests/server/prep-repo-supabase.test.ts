import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import { getPrepDeps, setPrepDeps } from '@/server/prep/deps';
import { MemoryJobCardRepo } from '@/server/prep/repo/memory';
import { JOB_CARD_COLS, SupabaseJobCardRepo } from '@/server/prep/repo/supabase';
import { JOB_CARD_COLUMNS, type JobCardInsert, type StepStatus } from '@/server/prep/repo/types';
import { fake } from './kb/supabase-fake';

const USER = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const CARD = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const INSERT_KEYS = [
  'user_id',
  'title',
  'company',
  'jd_text',
  'jd_file_id',
  'resume_file_id',
  'self_intro',
  'resume_snapshot',
  'config_snapshot',
  'redact_status',
  'redact_fail_reason',
] as const;

function insert(over: Partial<JobCardInsert> = {}): JobCardInsert {
  return { user_id: USER, title: '数据开发', jd_text: '岗'.repeat(50), ...over };
}

function repo(result: { data?: unknown; error?: { code: string } | null; count?: number } = {}) {
  const u = fake({ job_card: { data: null, count: 0, ...result } });
  return { db: new SupabaseJobCardRepo(u.client as SupabaseClient), log: u.log };
}

function argsOf(log: string[], prop: string): unknown[][] {
  const prefix = `job_card.${prop}(`;
  return log
    .filter((line) => line.startsWith(prefix))
    .map((line) => JSON.parse(line.slice(prefix.length, -1)) as unknown[]);
}

describe('SupabaseJobCardRepo', () => {
  it('AC-09-1 建卡按码点校验；select 含 0017 脱敏列；insert 带 user_id 与 redact，不含 phase', async () => {
    const rejected = repo();
    const deny = (over: Partial<JobCardInsert>, field: string, reason: string) =>
      expect(rejected.db.create(insert(over))).rejects.toMatchObject({ field, reason });
    await deny({ jd_text: '岗'.repeat(49) }, 'jd_text', 'too_short');
    await deny({ jd_text: '😀'.repeat(49) }, 'jd_text', 'too_short');
    await deny({ jd_text: '岗'.repeat(20_001) }, 'jd_text', 'too_long');
    await deny({ title: '' }, 'title', 'too_short');
    await deny({ company: '司'.repeat(51) }, 'company', 'too_long');
    await deny({ self_intro: '我'.repeat(501) }, 'self_intro', 'too_long');
    await deny(
      { config_snapshot: [] as unknown as Record<string, unknown> },
      'config_snapshot',
      'invalid',
    );
    expect(rejected.log).toEqual([]);

    const { db, log } = repo({ data: { id: CARD }, count: 0 });
    expect(await db.create(insert({ jd_text: '😀'.repeat(50), user_id: USER }))).toEqual({
      id: CARD,
    });
    expect(log[0]).toBe('from:job_card');
    expect(JOB_CARD_COLS.split(',')).toEqual([...JOB_CARD_COLUMNS]);
    expect(argsOf(log, 'select').map((args) => args[0])).toEqual(['id', JOB_CARD_COLS]);
    expect(argsOf(log, 'eq')).toEqual([['user_id', USER]]);
    expect(argsOf(log, 'is')).toEqual([['deleted_at', null]]);
    const payload = argsOf(log, 'insert')[0][0] as Record<string, unknown>;
    expect(Object.keys(payload).sort()).toEqual([...INSERT_KEYS].sort());
    expect(payload.user_id).toBe(USER);
    expect(payload.jd_text).toBe('😀'.repeat(50));
    expect(payload.redact_status).toBeNull();
    expect(payload.redact_fail_reason).toBeNull();
    expect(payload).not.toHaveProperty('phase');
    expect(payload).not.toHaveProperty('j14_free_regen_used');
    expect(INSERT_KEYS.every((key) => (JOB_CARD_COLUMNS as readonly string[]).includes(key))).toBe(
      true,
    );
  });

  it('AC-09-36 按 user_id 计未软删张数，达到 cardsMax 不插入', async () => {
    const full = repo({ count: 50 });
    await expect(full.db.create(insert())).rejects.toMatchObject({
      name: 'JobCardLimitError',
      key: 'job_cards',
      limit: 50,
    });
    expect(full.log.some((line) => line.startsWith('job_card.insert'))).toBe(false);
    expect(argsOf(full.log, 'eq')).toEqual([['user_id', USER]]);
    expect(argsOf(full.log, 'is')).toEqual([['deleted_at', null]]);
    expect(argsOf(full.log, 'select')[0]).toEqual(['id', { count: 'exact', head: true }]);

    const other = repo({ count: 50 });
    await expect(other.db.create(insert({ user_id: OTHER }))).rejects.toMatchObject({ limit: 50 });
    expect(argsOf(other.log, 'eq')).toEqual([['user_id', OTHER]]);

    const tight = repo({ count: 1 });
    await expect(tight.db.create(insert(), 1)).rejects.toMatchObject({ limit: 1 });
    expect(tight.log.some((line) => line.startsWith('job_card.insert'))).toBe(false);

    const room = repo({ data: { id: CARD }, count: 49 });
    expect(await room.db.create(insert(), 50)).toEqual({ id: CARD });
    expect(room.log.some((line) => line.startsWith('job_card.insert'))).toBe(true);
    expect(argsOf(room.log, 'eq')).toEqual([['user_id', USER]]);
  });

  it('AC-09-39 读取、列表、改步骤、软删都按 user_id 过滤，且只选 0002 列', async () => {
    const got = repo({ data: { id: CARD } });
    expect(await got.db.get(OTHER, CARD)).toEqual({ id: CARD });
    expect(argsOf(got.log, 'eq')).toEqual([
      ['user_id', OTHER],
      ['id', CARD],
    ]);
    expect(argsOf(got.log, 'is')).toEqual([['deleted_at', null]]);
    expect(argsOf(got.log, 'select')).toEqual([[JOB_CARD_COLS]]);

    const listed = repo({ data: null });
    expect(await listed.db.list(USER)).toEqual([]);
    expect(argsOf(listed.log, 'eq')).toEqual([['user_id', USER]]);
    expect(argsOf(listed.log, 'is')).toEqual([['deleted_at', null]]);
    expect(argsOf(listed.log, 'order')).toEqual([['updated_at', { ascending: false }]]);
    expect(argsOf(listed.log, 'select')).toEqual([[JOB_CARD_COLS]]);

    const step: StepStatus = { breakdown: 'ok', match: 'failed', plan: 'skipped' };
    const updated = repo({ data: { id: CARD, analyze_status: 'partial' } });
    expect(await updated.db.updateStepStatus(USER, CARD, step)).toEqual({
      id: CARD,
      analyze_status: 'partial',
    });
    expect(argsOf(updated.log, 'update')[0][0]).toEqual({
      step_status: step,
      analyze_status: 'partial',
    });
    expect(argsOf(updated.log, 'eq')).toEqual([
      ['user_id', USER],
      ['id', CARD],
    ]);
    expect(argsOf(updated.log, 'is')).toEqual([['deleted_at', null]]);
    expect(argsOf(updated.log, 'select')).toEqual([[JOB_CARD_COLS]]);

    const bad = {
      breakdown: 'skipped',
      match: 'pending',
      plan: 'pending',
    } as unknown as StepStatus;
    const invalid = repo();
    await expect(invalid.db.updateStepStatus(USER, CARD, bad)).rejects.toMatchObject({
      field: 'step_status',
      reason: 'invalid',
    });
    expect(invalid.log).toEqual([]);

    const removed = repo({ data: { id: CARD } });
    expect(await removed.db.delete(USER, CARD)).toEqual({ id: CARD });
    const payload = argsOf(removed.log, 'update')[0][0] as Record<string, unknown>;
    expect(payload.deleted_at).toEqual(expect.any(String));
    expect(payload.resume_snapshot).toBeNull();
    expect(payload.self_intro).toBeNull();
    expect(payload.breakdown_json).toBeNull();
    expect(payload.match_json).toBeNull();
    expect(payload.plan_json).toBeNull();
    expect(payload.questions_json).toBeNull();
    expect(payload.match_score).toBeNull();
    expect(payload.match_basis).toBeNull();
    expect(payload.confidence).toBeNull();
    expect(payload.last_error).toBeNull();
    expect(payload.jd_text).toBeNull();
    expect(payload).not.toHaveProperty('title');
    expect(argsOf(removed.log, 'eq')).toEqual([
      ['user_id', USER],
      ['id', CARD],
    ]);
    expect(argsOf(removed.log, 'is')).toEqual([['deleted_at', null]]);
    expect(argsOf(removed.log, 'select')).toEqual([[JOB_CARD_COLS]]);
  });

  it('AC-09-1 数据库错误只带 code，不带回原文', async () => {
    const secret = 'permission denied for table job_card';
    const u = fake({
      job_card: {
        data: null,
        error: { code: '42501', message: secret } as { code: string },
      },
    });
    const db = new SupabaseJobCardRepo(u.client);
    await expect(db.get(USER, CARD)).rejects.toThrow(/^db error 42501$/);
    await expect(db.list(USER)).rejects.toThrow(/^db error 42501$/);
  });

  it('AC-09-36 setPrepDeps 注入的仓库优先，不创建 Supabase 客户端', () => {
    const memory = new MemoryJobCardRepo();
    setPrepDeps({ repo: memory });
    try {
      expect(getPrepDeps().repo).toBe(memory);
      expect(getPrepDeps(new Request('http://localhost/job-cards')).repo).toBe(memory);
    } finally {
      setPrepDeps(null);
    }
  });

  it('AC-09-39 软删更新应把 jd_text 写成空', async () => {
    const { db, log } = repo({ data: null });
    await db.delete(USER, CARD);
    const payload = argsOf(log, 'update')[0][0] as Record<string, unknown>;
    expect(payload.jd_text).toBeNull();
  });
});
