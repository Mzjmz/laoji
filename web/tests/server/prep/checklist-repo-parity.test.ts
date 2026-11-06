import type { SupabaseClient } from '@supabase/supabase-js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PATCH } from '@/app/api/v1/job-cards/[jobCardId]/checklist/route';
import { setDeps } from '@/server/kb/context';
import { MemoryRepo } from '@/server/kb/repo/memory';
import { PrepCardDb, setPrepCardDb } from '@/server/prep/cards';
import { generateChecklist, readJobCard } from '@/server/prep/checklist';
import { setPrepDeps } from '@/server/prep/deps';
import { clearPrepReservations } from '@/server/prep/reservation';
import { MemoryJobCardRepo } from '@/server/prep/repo/memory';
import { SupabaseJobCardRepo } from '@/server/prep/repo/supabase';
import type { JobCardRepo, JobCardRow } from '@/server/prep/repo/types';
import { memCtx, OTHER, UID } from '../kb/helpers';
import { call, TOKEN } from '../kb/route-helpers';

vi.mock('@/server/prep/plan', () => ({
  planPrepChecklist: () =>
    Promise.resolve({
      content: JSON.stringify({
        checklist: [{ text: '补一条指标口径笔记' }, { text: '整理 Spark 分区要点' }],
        strategy: [
          { title: '先补口径', why: '岗位看指标', action: '去补笔记', follow_up: '口径谁定的' },
        ],
      }),
    }),
}));

const AT = '2026-10-28T00:00:00.000Z';
const DAY = '2026-10-28';
const CARD = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const FOREIGN = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const MISSING = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const STALE = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const JD = `负责离线数仓与指标口径。${'岗'.repeat(40)}`;
const ORIGINAL = process.env.PREP_REPO;
const FLAGS = { feature_p1_1b_enabled: false, feature_p1_1d_enabled: true };

type Filter = { op: 'eq' | 'is'; col: string; val: unknown };
type Mode = 'unset' | 'memory' | 'supabase';
type Item = { id?: string; done?: boolean; text?: string };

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
    jd_text: JD,
    config_snapshot: FLAGS,
    step_status: { breakdown: 'ok', match: 'ok', plan: 'pending' },
    analyze_status: 'generating',
    questions_status: 'none',
    breakdown_json: {
      summary: '这个岗位要做离线数仓。',
      skills: [
        { name: 'Hive', kind: 'hard' },
        { name: '沟通', kind: 'soft' },
      ],
    },
    match_json: {
      skills: [
        { name: 'Hive', level: 'mastered' },
        { name: '指标口径', level: 'gap' },
        { name: 'Spark', level: 'partial' },
      ],
    },
    progress: 0,
    stale: false,
    last_error: null,
    created_at: AT,
    updated_at: AT,
    deleted_at: null,
    ...over,
  } as JobCardRow;
}

function install() {
  const repo = new MemoryRepo();
  repo.usage.set(`${UID}:${DAY}`, [{ key: 'jobprep_daily', used: 1, reserved: 0 }]);
  const ctx = memCtx(repo);
  setDeps({
    repo,
    clock: ctx.clock,
    embedder: ctx.embedder,
    llm: ctx.llm,
    tokens: { verify: async (token) => (token === TOKEN ? UID : null) },
    rateLimit: async () => ({ ok: true, retryAfterSec: 0 }),
  });
  return { repo, ctx };
}

function itemsOf(card: { plan?: unknown } | null) {
  return (card?.plan as { checklist?: Item[] } | null)?.checklist ?? [];
}

function http(res: { status: number; body: Record<string, unknown> | null }) {
  const body = res.body ? { ...res.body } : null;
  if (body) delete body.request_id;
  return { status: res.status, body };
}

function patch(id: string, body: unknown) {
  return call(PATCH, 'PATCH', {
    path: `/api/v1/job-cards/${id}/checklist`,
    params: { jobCardId: id },
    body,
  });
}

function attach(mode: Mode) {
  const tick = clock();
  if (mode === 'supabase') {
    const fake = jobCardClient(tick);
    const repo = new SupabaseJobCardRepo(fake.client);
    setPrepCardDb(new PrepCardDb());
    setPrepDeps({ repo });
    process.env.PREP_REPO = 'supabase';
    return {
      repo: repo as JobCardRepo,
      read: readJobCard(repo),
      queries: fake.queries,
      put: (item: JobCardRow) => fake.rows.push(structuredClone(item)),
    };
  }
  const repo = new MemoryJobCardRepo(tick);
  const db = new PrepCardDb(repo);
  const decoy = jobCardClient(clock());
  setPrepCardDb(db);
  setPrepDeps({ repo: new SupabaseJobCardRepo(decoy.client) });
  if (mode === 'memory') process.env.PREP_REPO = 'memory';
  else delete process.env.PREP_REPO;
  return {
    repo: repo as JobCardRepo,
    read: readJobCard(repo, db),
    queries: decoy.queries,
    put: (item: JobCardRow) => repo.rows.set(item.id, structuredClone(item)),
  };
}

async function run(mode: Mode) {
  seq = 0;
  clearPrepReservations();
  const harness = install();
  const backend = attach(mode);
  backend.put(row(CARD, UID));
  backend.put(
    row(FOREIGN, OTHER, {
      plan_json: {
        checklist: [
          { id: 'foreign-item', text: '他人清单', done: false, target_category_id: null },
        ],
      },
    }),
  );
  const generated = await generateChecklist(harness.ctx, backend.repo, backend.read, CARD);
  const first = itemsOf(generated);
  const patched = http(
    await patch(CARD, { items: [{ ...first[0], done: true, text: '改成补口径笔记' }, first[1]] }),
  );
  const invalid = http(await patch(CARD, { items: [{ text: first[0]?.text, done: false }] }));
  const cross = http(
    await patch(FOREIGN, { items: [{ id: 'foreign-item', text: '改掉', done: true }] }),
  );
  const missing = http(await patch(MISSING, { items: [] }));
  const late = await generateChecklist(harness.ctx, backend.repo, backend.read, CARD, {
    leaseToken: STALE,
  });
  const usage = harness.repo.usage
    .get(`${UID}:${DAY}`)
    ?.find((item) => item.key === 'jobprep_daily');
  return {
    trace: {
      generated,
      patched,
      invalid,
      cross,
      missing,
      late,
      own: await backend.repo.get(UID, CARD),
      foreign: await backend.repo.get(OTHER, FOREIGN),
      events: harness.repo.events
        .filter((event) => event.name === 'late_result_discarded')
        .map((event) => ({ name: event.name, props: event.props })),
      usage: { used: usage?.used ?? 0, reserved: usage?.reserved ?? 0 },
    },
    queries: backend.queries.slice(),
  };
}

describe('清单仓储', () => {
  afterEach(() => {
    if (ORIGINAL === undefined) delete process.env.PREP_REPO;
    else process.env.PREP_REPO = ORIGINAL;
    setPrepDeps(null);
    setPrepCardDb(null);
    setDeps(null);
    clearPrepReservations();
    vi.restoreAllMocks();
  });

  it('AC-09-8 PREP_REPO 未设、memory 与假 SupabaseClient 的勾选、清单 id 和迟到写入一致', async () => {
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
    const ids = itemsOf(unset.trace.generated).map((item) => item.id);
    expect(itemsOf(unset.trace.patched.body)[0]).toMatchObject({
      id: ids[0],
      done: true,
      text: '改成补口径笔记',
    });
    expect(itemsOf(unset.trace.late).map((item) => item.id)).toEqual(ids);
    expect(itemsOf(unset.trace.late)[0]?.done).toBe(true);
    expect(unset.trace.cross.status).toBe(404);
    expect(unset.trace.usage).toEqual({ used: 1, reserved: 0 });
    expect(unset.trace.events).toEqual([
      {
        name: 'late_result_discarded',
        props: { job_card_id: CARD, kind: 'jobprep_daily', step: 'plan' },
      },
    ]);
    expect(unset.queries).toEqual([]);
    expect(memory.queries).toEqual([]);
    for (const filters of supabase.queries) {
      expect(filters.some((item) => item.op === 'eq' && item.col === 'user_id')).toBe(true);
      expect(filters).toContainEqual({ op: 'is', col: 'deleted_at', val: null });
    }
  });
});
