/** 同一组岗位卡 CRUD 在内存仓库与假 Supabase 上结果一致。卡级脱敏写在行上。 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as cardR from '@/app/api/v1/job-cards/[jobCardId]/route';
import * as postR from '@/app/api/v1/job-cards/route';
import {
  PrepCardDb,
  attachJobprepHold,
  prepCardDb,
  setPrepCardDb,
  type PrepFile,
} from '@/server/prep/cards';
import { setPrepDeps } from '@/server/prep/deps';
import { SupabaseJobCardRepo } from '@/server/prep/repo/supabase';
import { OTHER, UID } from '../kb/helpers';
import { call, installMemDeps } from '../kb/route-helpers';

const JD = '岗'.repeat(60);
const SNAP = '熟悉 Java 并发与 JVM 调优，负责过交易链路。';
const PHONE = '13812345678';
const RESUME = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const LEAKED = '99999999-9999-4999-8999-999999999999';
const ORIGINAL = process.env.PREP_REPO;
const EMPTY: Row = Object.assign(
  { company: null, jd_file_id: null, resume_file_id: null, self_intro: null },
  { resume_snapshot: null, j14_free_regen_used: false, config_snapshot: null },
  { analyze_status: 'none', questions_status: 'none', match_score: null, match_basis: null },
  { confidence: null, breakdown_json: null, match_json: null, plan_json: null },
  { questions_json: null, generic_questions: false, progress: 0, stale: false },
  { last_error: null, deleted_at: null, redact_status: null, redact_fail_reason: null, j14_free_pending: false },
  { step_status: { breakdown: 'pending', match: 'pending', plan: 'pending' } },
);

type Mode = 'unset' | 'supabase';
type Row = Record<string, unknown>;
type Hit = { status: number; body: Record<string, unknown> | null };

const st = installMemDeps();
let seq = 0;

function clock() {
  let t = Date.parse('2026-10-28T00:00:00.000Z');
  return () => new Date((t += 1000)).toISOString();
}
function view(res: Hit) {
  if (!res.body) return { status: res.status, body: null };
  const body = { ...res.body };
  delete body.request_id;
  return { status: res.status, body };
}
function post(body: unknown) {
  return call(postR.POST, 'POST', { body });
}
function one(id: string, method: 'GET' | 'PATCH' | 'DELETE', body?: unknown) {
  const handler = method === 'GET' ? cardR.GET : method === 'PATCH' ? cardR.PATCH : cardR.DELETE;
  return call(handler, method, { params: { jobCardId: id }, body });
}
function stubIds() {
  vi.spyOn(crypto, 'randomUUID').mockImplementation(
    () =>
      `00000000-0000-4000-8000-${(++seq).toString(16).padStart(12, '0')}` as ReturnType<
        typeof crypto.randomUUID
      >,
  );
}

// prettier-ignore
function chain(rows: Row[], now: () => string) {
  const start = (op: string, payload: Row | null) => {
    const filters: [string, unknown, boolean?][] = [];
    let single = false;
    let head = false;
    let ord: [string, boolean] | null = null;
    const hit = () => rows.filter((row) => filters.every(([col, val, isNull]) => (isNull ? row[col] == null : row[col] === val)));
    const api = {
      select(_c?: string, opt?: { head?: boolean }) { head = opt?.head === true; return api; },
      eq(col: string, val: unknown) { filters.push([col, val]); return api; },
      is(col: string, val: unknown) { filters.push([col, val, true]); return api; },
      order(col: string, opt?: { ascending?: boolean }) { ord = [col, opt?.ascending !== false]; return api; },
      maybeSingle() { single = true; return api; },
      single() { single = true; return api; },
      then(ok: (v: unknown) => unknown) {
        if (head) return ok({ data: null, error: null, count: hit().length });
        if (op === 'insert' && payload) {
          const at = now();
          const row = Object.assign(structuredClone(EMPTY), structuredClone(payload), { id: crypto.randomUUID(), created_at: at, updated_at: at });
          rows.push(row);
          return ok({ data: structuredClone(row), error: null });
        }
        const found = hit();
        if (op === 'update') {
          const target = found[0];
          if (!target) return ok({ data: null, error: null });
          if (payload) Object.assign(target, structuredClone(payload));
          target.updated_at = now();
          return ok({ data: single ? structuredClone(target) : [structuredClone(target)], error: null });
        }
        const key = ord?.[0];
        const dir = ord?.[1] === false ? -1 : 1;
        const sorted = key ? [...found].sort((a, b) => String(a[key]).localeCompare(String(b[key])) * dir) : found;
        const data = single ? structuredClone(sorted[0] ?? null) : sorted.map((row) => structuredClone(row));
        return ok({ data, error: null });
      },
    };
    return api;
  };
  return {
    select: (cols?: string, opt?: { head?: boolean }) => start('select', null).select(cols, opt),
    insert: (payload: Row) => start('insert', payload),
    update: (payload: Row) => start('update', payload),
  };
}

function memFile(id: string, over: Partial<PrepFile>): PrepFile {
  return Object.assign(
    { id, userId: UID, purpose: 'resume', parseStatus: 'done', redactStatus: 'ok' },
    { redactFailReason: null, extractedText: null, snapshot: SNAP, deleted: false },
    over,
  ) as PrepFile;
}
function upFile(id: string, over: Row): Row {
  return Object.assign(
    { id, user_id: UID, purpose: 'resume', parse_status: 'done', redact_status: 'ok' },
    { redact_fail_reason: null, extracted_text: null, resume_text_redacted: SNAP },
    { resume_deleted_at: null, file_deleted_at: null },
    over,
  );
}

function open(mode: Mode) {
  seq = 0;
  delete st.repo.publicConfig.job_cards_max;
  const cards: Row[] = [];
  const files: Row[] = [];
  const now = clock();
  setPrepCardDb(new PrepCardDb());
  if (mode === 'supabase') {
    setPrepDeps({
      repo: new SupabaseJobCardRepo({
        from(table: string) {
          if (table !== 'job_card' && table !== 'upload_file') throw new Error(table);
          return chain(table === 'job_card' ? cards : files, now);
        },
      } as unknown as SupabaseClient),
    });
    process.env.PREP_REPO = 'supabase';
    files.push(upFile(RESUME, {}));
  } else {
    delete process.env.PREP_REPO;
    setPrepDeps(null);
    prepCardDb().files.set(RESUME, memFile(RESUME, {}));
  }
  return {
    files,
    cards,
    // prettier-ignore
    steal(id: string) { const row = mode === 'supabase' ? cards.find((item) => item.id === id) : prepCardDb().repo.rows.get(id); if (row) row.user_id = OTHER; },
  };
}

describe('岗位卡 CRUD 两种仓库', () => {
  afterEach(() => {
    if (ORIGINAL === undefined) delete process.env.PREP_REPO;
    else process.env.PREP_REPO = ORIGINAL;
    setPrepDeps(null);
    setPrepCardDb(null);
    vi.restoreAllMocks();
  });

  async function script(mode: Mode) {
    stubIds();
    const backend = open(mode);
    const steps: Hit[] = [];
    const push = async (p: Promise<Hit>) => steps.push(view(await p));
    await push(post({ jd_text: JD, title: '甲', self_intro: '做过数仓' }));
    const id = steps[0]?.body?.id as string;
    await push(one(id, 'GET'));
    await push(one(id, 'PATCH', { title: '乙' }));
    await push(one(id, 'PATCH', { self_intro: '补充经历' }));
    await push(call(postR.GET, 'GET', { path: '/job-cards?limit=1' }));
    await push(post({ jd_text: JD, title: '有简历', resume_file_id: RESUME }));
    backend.steal(id);
    for (const method of ['GET', 'PATCH', 'DELETE'] as const)
      steps.push(view(await one(id, method, method === 'PATCH' ? { title: '偷' } : undefined)));
    await push(post({ jd_text: JD, title: '预留' }));
    const heldId = steps.at(-1)?.body?.id as string;
    let released = 0;
    // prettier-ignore
    attachJobprepHold(prepCardDb(), heldId, { release: async () => { released += 1; } });
    await push(one(heldId, 'DELETE'));
    await push(one(heldId, 'GET'));
    const resumeId = steps[5]?.body?.id as string;
    const stored =
      mode === 'supabase'
        ? backend.cards.find((item) => item.id === resumeId)
        : prepCardDb().repo.rows.get(resumeId);
    const storedRedact = stored?.redact_status ?? null;
    const storedFree = stored?.j14_free_regen_used === true;
    open(mode);
    st.repo.publicConfig.job_cards_max = 1;
    await push(post({ jd_text: JD, title: '仅有' }));
    const onlyId = steps.at(-1)?.body?.id as string;
    await push(post({ jd_text: JD, title: '第二' }));
    await one(onlyId, 'DELETE');
    await push(post({ jd_text: JD, title: '再建' }));
    await one(steps.at(-1)?.body?.id as string, 'DELETE');
    delete st.repo.publicConfig.job_cards_max;
    const statuses: number[] = [];
    for (let i = 0; i < 50; i++)
      statuses.push((await post({ jd_text: JD, title: `满${i}` })).status);
    const blocked = view(await post({ jd_text: JD, title: '第五十一' }));
    return { storedRedact, storedFree, released, statuses, blocked, steps };
  }

  it('AC-09-1 AC-09-36 AC-09-37 AC-09-39 两种仓库 list/create/get/PATCH/DELETE 一致，满 50 张 409，跨用户 404，删卡释放预留', async () => {
    const unset = await script('unset');
    vi.restoreAllMocks();
    const supabase = await script('supabase');
    expect(unset.storedRedact).toBe('ok');
    expect(supabase.storedRedact).toBe('ok');
    expect(unset.storedFree).toBe(false);
    expect(supabase.storedFree).toBe(false);
    expect(unset.released).toBe(1);
    expect(supabase.released).toBe(1);
    expect(supabase.steps).toEqual(unset.steps);
    expect(supabase.statuses).toEqual(unset.statuses);
    expect(supabase.blocked).toEqual(unset.blocked);
    expect(unset.blocked).toMatchObject({
      status: 409,
      body: { code: 'LIMIT_EXCEEDED', details: { key: 'job_cards', limit: 50 } },
    });
    expect(unset.steps.slice(6, 9).map((item) => item.status)).toEqual([404, 404, 404]);
    expect(JSON.stringify(unset.steps[5]?.body)).not.toContain(SNAP);
  });

  it('J14 leaked resume keeps card redact_status failed in supabase mode', async () => {
    stubIds();
    const backend = open('supabase');
    backend.files.push(upFile(LEAKED, { resume_text_redacted: `熟悉 Java。电话 ${PHONE}` }));
    const leaked = view(await post({ jd_text: JD, resume_file_id: LEAKED }));
    const id = leaked.body?.id as string;
    expect(leaked.body).toMatchObject({
      redact_status: 'failed',
      redact_fail_reason: 'strong_rule_hit',
      j14_free_regen_used: false,
      resume_file_id: null,
    });
    expect(JSON.stringify(leaked.body)).not.toContain(PHONE);
    const stored = backend.cards.find((item) => item.id === id);
    expect(stored).toMatchObject({
      redact_status: 'failed',
      redact_fail_reason: 'strong_rule_hit',
      j14_free_regen_used: false,
    });
    const file = backend.files.find((item) => item.id === LEAKED);
    if (file) {
      file.resume_deleted_at = '2026-10-28T01:00:00.000Z';
      file.file_deleted_at = '2026-10-28T01:00:00.000Z';
    }
    const again = view(await one(id, 'GET'));
    expect(again.body?.redact_status).toBe('failed');
    expect(again.body?.j14_free_regen_used).toBe(false);
    expect(JSON.stringify(again.body)).not.toContain(PHONE);
  });

  it('J17 pending resume is 409 in supabase mode and does not store pending', async () => {
    stubIds();
    const backend = open('supabase');
    const pending = '88888888-8888-4888-8888-888888888888';
    backend.files.push(
      upFile(pending, { redact_status: 'pending', parse_status: 'pending', resume_text_redacted: null }),
    );
    const res = view(await post({ jd_text: JD, resume_file_id: pending }));
    expect(res).toMatchObject({
      status: 409,
      body: { code: 'STATE_CONFLICT', details: { reason: 'redacting' } },
    });
    expect(backend.cards).toHaveLength(0);
    expect(backend.cards.some((item) => item.redact_status === 'pending')).toBe(false);
  });

  it('card redact_status survives resume deletion and a later title edit', async () => {
    for (const mode of ['unset', 'supabase'] as const) {
      stubIds();
      const backend = open(mode);
      const created = view(await post({ jd_text: JD, title: '有简历', resume_file_id: RESUME }));
      const id = created.body?.id as string;
      expect(created.body).toMatchObject({
        redact_status: 'ok',
        j14_free_regen_used: false,
        has_resume: true,
      });
      if (mode === 'supabase') {
        const file = backend.files.find((item) => item.id === RESUME);
        if (file) {
          file.resume_deleted_at = '2026-10-28T01:00:00.000Z';
          file.file_deleted_at = '2026-10-28T01:00:00.000Z';
        }
        const card = backend.cards.find((item) => item.id === id);
        if (card) card.resume_file_id = null;
      } else {
        const file = prepCardDb().files.get(RESUME);
        if (file) file.deleted = true;
        const card = prepCardDb().repo.rows.get(id);
        if (card) card.resume_file_id = null;
      }
      expect(view(await one(id, 'GET')).body).toMatchObject({
        redact_status: 'ok',
        redact_fail_reason: null,
        resume_file_id: null,
        has_resume: true,
        j14_free_regen_used: false,
      });
      expect(view(await one(id, 'PATCH', { title: '改标题' })).body).toMatchObject({
        title: '改标题',
        redact_status: 'ok',
        j14_free_regen_used: false,
        has_resume: true,
      });
      vi.restoreAllMocks();
    }
  });
});
