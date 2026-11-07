/** AC-09-15：同一组押题用例在内存仓库与假 SupabaseClient 上结果一致。 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PATCH as patchQuestion } from '@/app/api/v1/job-cards/[jobCardId]/questions/[questionId]/route';
import { POST as postQuestions } from '@/app/api/v1/job-cards/[jobCardId]/questions/route';
import { clearRateLimitMemory } from '@/server/http/rate-limit';
import { PrepCardDb, setPrepCardDb } from '@/server/prep/cards';
import { setPrepDeps } from '@/server/prep/deps';
import { setQuestionCards } from '@/server/prep/questions-service';
import { MemoryJobCardRepo } from '@/server/prep/repo/memory';
import { SupabaseJobCardRepo } from '@/server/prep/repo/supabase';
import type { JobCardRepo, JobCardRow } from '@/server/prep/repo/types';
import { OTHER, UID } from '../kb/helpers';
import { call } from '../kb/route-helpers';
import { JD, SNAP, install, usage, useQuestionsHarness } from './questions-fixture';

const AT = '2026-10-28T00:00:00.000Z';
const CARD = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const FOREIGN = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const MISSING = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const RESUME = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const FOREIGN_Q = '00000000-0000-4000-8000-0000000000b1';
const ORIGINAL = process.env.PREP_REPO;

type Filter = { op: 'eq' | 'is'; col: string; val: unknown };
type Mode = 'unset' | 'memory' | 'supabase';
type Hit = { status: number; body: Record<string, unknown> | null };

let seq = 0;

function clock() {
  let t = Date.parse(AT);
  return () => new Date((t += 1000));
}

function same(item: JobCardRow, filters: Filter[]) {
  return filters.every((f) => {
    const value = item[f.col as keyof JobCardRow];
    if (f.op === 'is') return f.val === null ? value == null : value === f.val;
    return value === f.val;
  });
}

/** 只实现押题用到的 job_card 读改。update 时模拟 0002 set_updated_at。 */
function jobCardClient(now: () => Date) {
  const rows: JobCardRow[] = [];
  const queries: Filter[][] = [];
  const chain = (op: 'select' | 'update', payload: Record<string, unknown> | null) => {
    const filters: Filter[] = [];
    const api = {
      select() {
        return api;
      },
      eq(col: string, val: unknown) {
        filters.push({ op: 'eq', col, val });
        return api;
      },
      is(col: string, val: unknown) {
        filters.push({ op: 'is', col, val });
        return api;
      },
      maybeSingle() {
        queries.push(filters.map((item) => ({ ...item })));
        const matched = rows.filter((item) => same(item, filters));
        if (op === 'select') {
          return Promise.resolve({
            data: matched[0] ? structuredClone(matched[0]) : null,
            error: null,
          });
        }
        const target = matched[0];
        if (!target) return Promise.resolve({ data: null, error: null });
        if (payload) Object.assign(target, structuredClone(payload));
        target.updated_at = now().toISOString();
        return Promise.resolve({ data: structuredClone(target), error: null });
      },
    };
    return api;
  };
  const client = {
    from(table: string) {
      if (table !== 'job_card') throw new Error(`unexpected table ${table}`);
      return {
        select: () => chain('select', null),
        update: (payload: Record<string, unknown>) => chain('update', payload),
      };
    },
  };
  return { client: client as unknown as SupabaseClient, rows, queries };
}

function row(id: string, userId: string, over: Partial<JobCardRow> = {}): JobCardRow {
  return {
    id,
    user_id: userId,
    title: '数据开发',
    company: null,
    jd_text: JD,
    jd_file_id: null,
    resume_file_id: null,
    self_intro: null,
    resume_snapshot: null,
    j14_free_regen_used: false,
    config_snapshot: null,
    step_status: { breakdown: 'ok', match: 'ok', plan: 'ok' },
    analyze_status: 'ready',
    questions_status: 'none',
    match_score: null,
    match_basis: null,
    confidence: null,
    breakdown_json: null,
    match_json: null,
    plan_json: null,
    questions_json: null,
    generic_questions: false,
    progress: 0,
    stale: false,
    last_error: null,
    created_at: AT,
    updated_at: AT,
    deleted_at: null,
    redact_status: null,
    redact_fail_reason: null,
    j14_free_pending: false,
    ...over,
  };
}

function foreign(): JobCardRow {
  return row(FOREIGN, OTHER, {
    title: '他人岗位',
    questions_status: 'ready',
    questions_json: [
      {
        id: FOREIGN_Q,
        category: 'project',
        stem: '他人题',
        skill: 'Hive',
        basis: 'jd',
        entry_ids: [],
        points: ['先写定义'],
        status: 'unpracticed',
      },
    ],
    progress: 100,
  });
}

function view(res: Hit) {
  const body = res.body ? { ...res.body } : null;
  if (body) delete body.request_id;
  return { status: res.status, body };
}

function post(id: string) {
  return call(postQuestions, 'POST', {
    path: `/api/v1/job-cards/${id}/questions`,
    params: { jobCardId: id },
  });
}

function patch(cardId: string, questionId: string, body: unknown) {
  return call(patchQuestion, 'PATCH', {
    path: `/api/v1/job-cards/${cardId}/questions/${questionId}`,
    params: { jobCardId: cardId, questionId },
    body,
  });
}

function attach(mode: Mode) {
  const tick = clock();
  if (mode === 'supabase') {
    const fake = jobCardClient(tick);
    const repo = new SupabaseJobCardRepo(fake.client);
    const decoy = new MemoryJobCardRepo(clock());
    setPrepCardDb(new PrepCardDb(decoy));
    setQuestionCards(decoy);
    setPrepDeps({ repo });
    process.env.PREP_REPO = 'supabase';
    return {
      repo: repo as JobCardRepo,
      queries: fake.queries,
      put: (item: JobCardRow) => fake.rows.push(structuredClone(item)),
    };
  }
  const repo = new MemoryJobCardRepo(tick);
  const empty = jobCardClient(clock());
  setPrepCardDb(new PrepCardDb(repo));
  setQuestionCards(repo);
  setPrepDeps({ repo: new SupabaseJobCardRepo(empty.client) });
  if (mode === 'memory') process.env.PREP_REPO = 'memory';
  else delete process.env.PREP_REPO;
  return {
    repo: repo as JobCardRepo,
    queries: empty.queries,
    put: (item: JobCardRow) => repo.rows.set(item.id, structuredClone(item)),
  };
}

async function run(mode: Mode) {
  seq = 0;
  clearRateLimitMemory();
  const harness = install();
  const backend = attach(mode);
  backend.put(row(CARD, UID, { resume_snapshot: SNAP, resume_file_id: RESUME }));
  backend.put(foreign());
  const missing = view(await post(MISSING));
  const generated = view(await post(CARD));
  const questions = (generated.body?.questions ?? []) as { id?: string }[];
  const patched = view(await patch(CARD, questions[0]?.id ?? MISSING, { status: 'mastered' }));
  const crossPost = view(await post(FOREIGN));
  const crossPatch = view(await patch(FOREIGN, FOREIGN_Q, { status: 'mastered' }));
  harness.setBody({ questions: [] });
  const regen = view(await post(CARD));
  const queries = backend.queries.slice();
  return {
    trace: {
      missing,
      generated,
      patched,
      crossPost,
      crossPatch,
      regen,
      own: await backend.repo.get(UID, CARD),
      foreign: await backend.repo.get(OTHER, FOREIGN),
      usage: usage(harness.repo),
    },
    queries,
  };
}

describe('押题仓储', () => {
  useQuestionsHarness();

  afterEach(() => {
    if (ORIGINAL === undefined) delete process.env.PREP_REPO;
    else process.env.PREP_REPO = ORIGINAL;
    setPrepDeps(null);
    vi.restoreAllMocks();
  });

  it('AC-09-15 PREP_REPO 未设、memory 与注入假 SupabaseClient 的押题结果一致，跨用户 404', async () => {
    vi.spyOn(crypto, 'randomUUID').mockImplementation(
      () =>
        `00000000-0000-4000-8000-${(++seq).toString(16).padStart(12, '0')}` as ReturnType<
          typeof crypto.randomUUID
        >,
    );
    const unset = await run('unset');
    const memory = await run('memory');
    const supabase = await run('supabase');
    expect(memory.trace).toEqual(unset.trace);
    expect(supabase.trace).toEqual(unset.trace);
    expect(unset.trace.missing.status).toBe(404);
    expect(unset.trace.generated.status).toBe(202);
    expect(unset.trace.generated.body).toMatchObject({
      questions_status: 'ready',
      generic_questions: false,
      progress: 100,
    });
    expect(unset.trace.generated.body?.questions).toHaveLength(12);
    expect(unset.trace.patched.status).toBe(204);
    expect(unset.trace.crossPost.status).toBe(404);
    expect(unset.trace.crossPatch.status).toBe(404);
    expect(unset.trace.foreign?.questions_json).toEqual(foreign().questions_json);
    expect(unset.trace.regen.body).toMatchObject({
      questions_status: 'ready',
      last_error: 'prep.failed',
    });
    const kept = (unset.trace.regen.body?.questions ?? []) as { status?: string }[];
    expect(kept[0]?.status).toBe('mastered');
    expect(unset.trace.usage).toEqual({ used: 1, reserved: 0 });
    expect(unset.queries).toEqual([]);
    expect(memory.queries).toEqual([]);
    expect(supabase.queries.length).toBeGreaterThan(0);
    for (const filters of supabase.queries) {
      expect(filters).toContainEqual({ op: 'eq', col: 'user_id', val: UID });
      expect(filters).toContainEqual({ op: 'is', col: 'deleted_at', val: null });
    }
  });
});
