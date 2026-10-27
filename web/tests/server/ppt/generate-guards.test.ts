import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET, PATCH } from '@/app/api/v1/ppt/projects/[projectId]/route';
import { POST as generate } from '@/app/api/v1/ppt/projects/[projectId]/generate/route';
import { POST as create } from '@/app/api/v1/ppt/projects/route';
import { setDeps } from '@/server/kb/context';
import { PptDb, setPptDb } from '@/server/ppt/projects';

const bag = vi.hoisted(() => ({ pending: [] as Array<() => Promise<void>> }));
vi.mock('next/server', () => ({
  after: (task: () => Promise<void> | void) => {
    bag.pending.push(async () => {
      await task();
    });
  },
}));
import { OTHER, UID, clock, memCtx } from '../kb/helpers';
import { TOKEN, call, installMemDeps } from '../kb/route-helpers';

const st = installMemDeps();
const DATE = '2026-10-28';
const TOKEN_B = 'tok-other';
let db = new PptDb();

beforeEach(() => {
  bag.pending.length = 0;
  db = new PptDb();
  setPptDb(db);
});
afterEach(() => setPptDb(null));

const page = (title: string) => ({ title, points: ['甲要点', '乙要点'] });
const outline = [page('开场'), page('方法'), page('收束')];
const patch = (id: string, body: unknown) =>
  call(PATCH, 'PATCH', { params: { projectId: id }, body });
const gen = (id: string, token?: string) =>
  call(generate, 'POST', { params: { projectId: id }, ...(token ? { token } : {}) });
const flush = async () => {
  for (const task of bag.pending.splice(0)) await task();
};
const view = (id: string) => call(GET, 'GET', { params: { projectId: id } });

async function pptUsage(user = UID) {
  const row = (await st.repo.getQuotaUsage(user, DATE)).find((item) => item.key === 'ppt_daily');
  return { used: row?.used ?? 0, reserved: row?.reserved ?? 0 };
}

async function project() {
  const conv = await st.repo.insertConversation({
    user_id: UID,
    type: 'reading',
    title: null,
    use_kb: false,
    space_scope: { mode: 'all' },
    book_title: '虚构书稿',
    book_author: null,
  });
  const res = await call(create, 'POST', { body: { conversation_id: conv.id } });
  expect(res.status).toBe(201);
  return String(res.body?.id);
}

async function ready(id: string) {
  expect((await patch(id, { outline, template_id: 'candy_purple' })).status).toBe(200);
}

describe('POST /ppt/projects/:id/generate 守卫', () => {
  it('AC-12-8: 没有大纲时 POST generate 返回 400 required', async () => {
    const id = await project();
    expect((await patch(id, { template_id: 'candy_purple' })).status).toBe(200);
    const res = await gen(id);
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: { field: 'outline', reason: 'required' },
    });
    expect(bag.pending).toHaveLength(0);
    expect(await pptUsage()).toEqual({ used: 0, reserved: 0 });
    expect((await view(id)).body?.status).toBe('draft');
  });

  it('AC-12-8: 没有 template_id 时 POST generate 返回 400 required', async () => {
    const id = await project();
    expect((await patch(id, { outline })).status).toBe(200);
    const res = await gen(id);
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: { field: 'template_id', reason: 'required' },
    });
    expect(bag.pending).toHaveLength(0);
    expect(await pptUsage()).toEqual({ used: 0, reserved: 0 });
    expect((await view(id)).body?.status).toBe('draft');
  });

  it('AC-12-8: 过期未确认时 POST generate 返回 400 needs_confirm 且不扣额度', async () => {
    const id = await project();
    await ready(id);
    expect((await gen(id)).status).toBe(202);
    await flush();
    expect(await pptUsage()).toEqual({ used: 1, reserved: 0 });
    const edited = await patch(id, { scope: { audience: '读书笔记' } });
    expect(edited.status).toBe(200);
    expect(edited.body?.stale_flags).toMatchObject({ outline: true, template: true });
    const denied = await gen(id);
    expect(denied.status).toBe(400);
    expect(denied.body).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: { field: 'stale_flags', reason: 'needs_confirm' },
    });
    expect(bag.pending).toHaveLength(0);
    expect(await pptUsage()).toEqual({ used: 1, reserved: 0 });
    expect((await view(id)).body?.status).toBe('succeeded');
  });

  it('AC-12-8: 未知模板时 POST generate 返回 400', async () => {
    const id = await project();
    await ready(id);
    const row = db.projects.get(id);
    if (!row) throw new Error('project missing');
    row.templateId = 'not_a_template';
    const res = await gen(id);
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: { field: 'template_id', reason: 'unknown' },
    });
    expect(bag.pending).toHaveLength(0);
    expect(await pptUsage()).toEqual({ used: 0, reserved: 0 });
    expect((await view(id)).body?.status).toBe('draft');
  });

  it('AC-G-5: 其他用户的 projectId POST generate 返回 404', async () => {
    const id = await project();
    await ready(id);
    memCtx(st.repo, OTHER);
    setDeps({
      repo: st.repo,
      clock,
      embedder: st.embedder,
      llm: st.llm,
      tokens: {
        verify: async (token) => {
          if (token === TOKEN) return UID;
          if (token === TOKEN_B) return OTHER;
          return null;
        },
      },
      rateLimit: async () => ({ ok: true, retryAfterSec: 0 }),
    });
    const denied = await gen(id, TOKEN_B);
    expect(denied.status).toBe(404);
    expect(denied.body).toMatchObject({ code: 'NOT_FOUND', message: '内容不存在或已删除' });
    expect(denied.body).not.toHaveProperty('outline');
    expect(bag.pending).toHaveLength(0);
    expect(await pptUsage()).toEqual({ used: 0, reserved: 0 });
    expect(await pptUsage(OTHER)).toEqual({ used: 0, reserved: 0 });
    const own = await view(id);
    expect(own.status).toBe(200);
    expect(own.body).toMatchObject({ id, status: 'draft', template_id: 'candy_purple' });
  });

  it('AC-G-15: 并发两次 POST generate 只预扣一次且不重复结算', async () => {
    const id = await project();
    await ready(id);
    const [first, second] = await Promise.all([gen(id), gen(id)]);
    expect([first.status, second.status].sort()).toEqual([202, 202]);
    expect([first.body?.status, second.body?.status]).toEqual(['generating', 'generating']);
    expect(bag.pending).toHaveLength(1);
    expect(await pptUsage()).toEqual({ used: 0, reserved: 1 });
    await flush();
    expect(await pptUsage()).toEqual({ used: 1, reserved: 0 });
    expect((await view(id)).body).toMatchObject({ status: 'succeeded', step: 'generate' });
    expect(bag.pending).toHaveLength(0);
  });
});
