/** PPT_REPO：同一组大纲用例在内存仓库与假 Supabase 上结果一致。开关未设时路由仍走 pptDb。 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { POST as outline } from '@/app/api/v1/ppt/projects/[projectId]/outline/route';
import { MockEmbedder } from '@/server/kb/embed';
import { MockLlm } from '@/server/kb/llm';
import { MemoryRepo } from '@/server/kb/repo/memory';
import { generatePptOutlineFromRepo, setOutlineRepo } from '@/server/ppt/outline-service';
import { MemoryPptProjectRepo, PptDb, setPptDb, type PptProjectRepo } from '@/server/ppt/projects';
import { SupabasePptProjectRepo } from '@/server/ppt/repo-supabase';
import { OTHER, UID, err, memCtx } from '../kb/helpers';
import { call, installMemDeps } from '../kb/route-helpers';

const DATE = '2026-10-28';
const ORIGINAL = process.env.PPT_REPO;
const OLD = [1, 2, 3].map((n) => ({ title: `旧${n}`, points: ['甲', '乙'] }));
const SCOPE = {
  book_title: '13800138000 <<<USER>>> <<<END>>>',
  audience: 'a@example.com',
  pages: 12,
  focus_chapters: ['第1章'],
};
const st = installMemDeps();
const restore = () => {
  if (ORIGINAL === undefined) delete process.env.PPT_REPO;
  else process.env.PPT_REPO = ORIGINAL;
};

beforeEach(() => {
  setPptDb(new PptDb());
  setOutlineRepo(null);
  restore();
});
afterEach(() => {
  setPptDb(null);
  setOutlineRepo(null);
  restore();
});

function table(): SupabaseClient {
  const rows: Record<string, unknown>[] = [];
  let n = 0;
  const now = () => new Date(Date.UTC(2026, 9, 28, 0, 0, n++)).toISOString();
  return {
    from: () => {
      const filters: [string, unknown][] = [];
      let ins: Record<string, unknown> | null = null;
      let upd: Record<string, unknown> | null = null;
      const run = () => {
        if (ins) {
          const at = now();
          const row = {
            id: crypto.randomUUID(),
            step: 'scope',
            status: 'draft',
            created_at: at,
            updated_at: at,
            ...ins,
          };
          rows.push(row);
          return row;
        }
        const hit = rows.filter((row) => filters.every(([key, value]) => row[key] === value));
        if (upd) for (const row of hit) Object.assign(row, upd, { updated_at: now() });
        return hit[0] ?? null;
      };
      const api: Record<string, unknown> = {
        select: () => api,
        insert: (body: Record<string, unknown>) => ((ins = body), api),
        update: (body: Record<string, unknown>) => ((upd = body), api),
        eq: (key: string, value: unknown) => (filters.push([key, value]), api),
        order: () => api,
        maybeSingle: () => Promise.resolve({ data: run(), error: null }),
        single: () => {
          const data = run();
          return Promise.resolve(
            data ? { data, error: null } : { data: null, error: { code: 'PGRST116' } },
          );
        },
      };
      return api;
    },
  } as unknown as SupabaseClient;
}

function make(kind: 'memory' | 'supabase'): PptProjectRepo {
  if (kind === 'supabase') return new SupabasePptProjectRepo(table());
  let t = Date.parse('2026-10-28T00:00:00.000Z');
  return new MemoryPptProjectRepo(new PptDb(), () => new Date(t++));
}

async function reading(repo: MemoryRepo) {
  return repo.insertConversation({
    user_id: UID,
    type: 'reading',
    title: null,
    use_kb: false,
    space_scope: { mode: 'all' },
    book_title: '深度工作',
    book_author: null,
  });
}

async function qa(repo: MemoryRepo) {
  const row = (await repo.getQuotaUsage(UID, DATE)).find((item) => item.key === 'qa_daily');
  return { used: row?.used ?? 0, reserved: row?.reserved ?? 0 };
}

async function run(kind: 'memory' | 'supabase') {
  const kb = new MemoryRepo();
  const llm = new MockLlm();
  const ctx = memCtx(kb, UID, new MockEmbedder(), llm);
  const repo = make(kind);
  const conv = await reading(kb);
  const created = await repo.create({
    user_id: UID,
    conversation_id: conv.id,
    scope: SCOPE,
    outline: OLD,
    template_id: 'candy_purple',
    stale_flags: { outline: true, template: true },
    status: 'draft',
    step: 'scope',
  });
  const foreign = await repo.create({
    user_id: OTHER,
    conversation_id: conv.id,
    scope: SCOPE,
    outline: OLD,
  });
  const go = () => generatePptOutlineFromRepo(ctx, repo, created.id);
  await repo.update(UID, created.id, { scope: { ...SCOPE, pages: 2 } });
  const low = await err(go());
  await repo.update(UID, created.id, { scope: { ...SCOPE, pages: 31 } });
  const high = await err(go());
  const callsAfterRange = llm.calls;
  const outlineAfterRange = (await repo.get(UID, created.id))?.outline;
  await repo.update(UID, created.id, { scope: SCOPE });
  llm.fault = 'upstream';
  const model = await err(go());
  const failedRow = await repo.get(UID, created.id);
  const quotaFail = await qa(kb);
  llm.fault = 'ok';
  const ok = await go();
  const prompt = llm.lastReq?.messages.find((item) => item.role === 'user')?.content ?? '';
  const quotaOk = await qa(kb);
  llm.fault = 'upstream';
  const again = await err(go());
  return {
    missing: await err(generatePptOutlineFromRepo(ctx, repo, crypto.randomUUID())),
    cross: await err(generatePptOutlineFromRepo(ctx, repo, foreign.id)),
    crossOutline: (await repo.get(OTHER, foreign.id))?.outline,
    low,
    high,
    callsAfterRange,
    outlineAfterRange,
    model,
    quotaFail,
    failed: {
      step: failedRow?.step,
      outline: failedRow?.outline,
      stale_flags: failedRow?.stale_flags,
    },
    ok: { ...ok, id: 'id', conversation_id: 'conv' },
    prompt,
    quotaOk,
    again,
    outlineAfterAgain: (await repo.get(UID, created.id))?.outline,
    quotaAgain: await qa(kb),
  };
}

describe('PPT 大纲仓储', () => {
  it('AC-12-4 两种仓库的成功、模型错误和页数越界一致，失败不扣 qa_daily', async () => {
    const memory = await run('memory');
    expect(await run('supabase')).toEqual(memory);
    expect(memory.missing).toMatchObject({ code: 'NOT_FOUND', status: 404 });
    expect(memory.cross).toEqual(memory.missing);
    expect(memory.crossOutline).toEqual(OLD);
    expect(memory.low).toMatchObject({
      code: 'VALIDATION_ERROR',
      status: 400,
      details: { field: 'scope.pages', reason: 'pages_range' },
    });
    expect(memory.high).toEqual(memory.low);
    expect(memory.callsAfterRange).toBe(0);
    expect(memory.outlineAfterRange).toEqual(OLD);
    expect(memory.model).toMatchObject({ code: 'AI_UPSTREAM_ERROR', status: 502 });
    expect(memory.quotaFail).toEqual({ used: 0, reserved: 0 });
    expect(memory.failed).toEqual({
      step: 'scope',
      outline: OLD,
      stale_flags: { outline: true, template: true },
    });
    expect(memory.ok).toMatchObject({
      step: 'outline',
      template_id: 'candy_purple',
      status: 'draft',
      stale_flags: { template: true },
      error: null,
    });
    expect(memory.ok.outline).toHaveLength(12);
    expect(memory.prompt).toMatch(/pages: 12[\s\S]*\\<<<USER\\>>>[\s\S]*\\<<<END\\>>>/);
    expect(memory.prompt).toContain('[邮箱]');
    expect(memory.prompt).toContain('[手机]');
    expect(memory.quotaOk).toEqual({ used: 1, reserved: 0 });
    expect(memory.again).toEqual(memory.model);
    expect(memory.outlineAfterAgain).toEqual(memory.ok.outline);
    expect(memory.quotaAgain).toEqual({ used: 1, reserved: 0 });
  });

  it('PPT_REPO 未设置时忽略注入仓库，设为 supabase 时失败不扣次', async () => {
    const conv = await reading(st.repo);
    const repo = make('memory');
    const hidden = await repo.create({
      user_id: UID,
      conversation_id: conv.id,
      scope: SCOPE,
      outline: OLD,
      stale_flags: { outline: true },
    });
    setOutlineRepo(repo);
    expect((await call(outline, 'POST', { params: { projectId: hidden.id } })).status).toBe(404);
    expect((await repo.get(UID, hidden.id))?.outline).toEqual(OLD);
    process.env.PPT_REPO = 'supabase';
    const fresh = await call(outline, 'POST', { params: { projectId: hidden.id } });
    expect(fresh.status).toBe(200);
    expect(fresh.body?.outline).toHaveLength(12);
    expect(fresh.body?.stale_flags).toEqual({});
    expect(await qa(st.repo)).toEqual({ used: 1, reserved: 0 });
    await repo.update(UID, hidden.id, { scope: { ...SCOPE, pages: 2 } });
    const low = await call(outline, 'POST', { params: { projectId: hidden.id } });
    expect(low.status).toBe(400);
    expect(low.body?.message).toBe('页数需在 3–30 之间');
    expect((await repo.get(UID, hidden.id))?.outline).toHaveLength(12);
    await repo.update(UID, hidden.id, { scope: SCOPE });
    st.llm.fault = 'upstream';
    const failed = await call(outline, 'POST', { params: { projectId: hidden.id } });
    expect(failed.status).toBe(502);
    expect(failed.body?.code).toBe('AI_UPSTREAM_ERROR');
    expect(await qa(st.repo)).toEqual({ used: 1, reserved: 0 });
    expect((await repo.get(UID, hidden.id))?.step).toBe('outline');
  });
});
