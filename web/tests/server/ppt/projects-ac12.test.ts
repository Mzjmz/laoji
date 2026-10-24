import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET, PATCH } from '@/app/api/v1/ppt/projects/[projectId]/route';
import { POST as generate } from '@/app/api/v1/ppt/projects/[projectId]/generate/route';
import { POST as create } from '@/app/api/v1/ppt/projects/route';
import { GET as templates } from '@/app/api/v1/ppt/templates/route';
import { COPY } from '@/lib/generated/error-map';
import { setPptDb, PptDb } from '@/server/ppt/projects';

const bag = vi.hoisted(() => ({ pending: [] as Array<() => Promise<void>> }));
vi.mock('next/server', () => ({
  after: (task: () => Promise<void> | void) => {
    bag.pending.push(async () => {
      await task();
    });
  },
}));
import { UID } from '../kb/helpers';
import { call, installMemDeps } from '../kb/route-helpers';

const st = installMemDeps();
beforeEach(() => {
  bag.pending.length = 0;
  setPptDb(new PptDb());
});
afterEach(() => setPptDb(null));

const page = (title: string) => ({ title, points: ['甲要点', '乙要点'] });
const deck = (n: number) => Array.from({ length: n }, (_, i) => page(`第${i + 1}页`));
const patch = (id: string, body: unknown) =>
  call(PATCH, 'PATCH', { params: { projectId: id }, body });
const flush = async () => {
  for (const task of bag.pending.splice(0)) await task();
};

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
  return { id: String(res.body?.id) };
}

async function expectPagesRange(
  res: Awaited<ReturnType<typeof patch>>,
  field: 'scope.pages' | 'outline',
) {
  expect(res.status).toBe(400);
  expect(res.body).toMatchObject({
    code: 'VALIDATION_ERROR',
    message: COPY['ppt.pages_range'],
    details: { field, reason: 'pages_range' },
  });
}

describe('PPT /projects AC-12', () => {
  it('AC-12-3: 回到范围后章节、用途、页数和大纲都还在', async () => {
    const { id } = await project();
    const outline = [page('开场'), page('方法'), page('收束')];
    await patch(id, {
      scope: { focus_chapters: ['第1章', '第2章'], audience: '面试准备', pages: 8 },
    });
    await patch(id, { outline });
    const back = await patch(id, { step: 'scope' });
    const kept = {
      step: 'scope',
      scope: {
        book_title: '虚构书稿',
        audience: '面试准备',
        pages: 8,
        focus_chapters: ['第1章', '第2章'],
      },
      outline,
    };
    expect(back.status).toBe(200);
    expect(back.body).toMatchObject(kept);
    expect((await call(GET, 'GET', { params: { projectId: id } })).body).toMatchObject(kept);
  });

  it('AC-12-4: 页数 2 与 31 为 pages_range，3 与 30 可通过（范围与大纲）', async () => {
    const { id } = await project();
    await expectPagesRange(await patch(id, { scope: { pages: 2 } }), 'scope.pages');
    await expectPagesRange(await patch(id, { scope: { pages: 31 } }), 'scope.pages');
    expect((await call(GET, 'GET', { params: { projectId: id } })).body?.scope).toMatchObject({
      pages: 12,
    });
    const pages3 = await patch(id, { scope: { pages: 3 } });
    expect(pages3.status).toBe(200);
    expect(pages3.body?.scope).toMatchObject({ pages: 3 });
    const pages30 = await patch(id, { scope: { pages: 30 } });
    expect(pages30.status).toBe(200);
    expect(pages30.body?.scope).toMatchObject({ pages: 30 });

    await expectPagesRange(await patch(id, { outline: deck(2) }), 'outline');
    await expectPagesRange(await patch(id, { outline: deck(31) }), 'outline');
    expect(await call(GET, 'GET', { params: { projectId: id } })).not.toHaveProperty(
      'body.outline',
    );
    const outline3 = await patch(id, { outline: deck(3) });
    expect(outline3.status).toBe(200);
    expect(outline3.body?.outline).toHaveLength(3);
    await expectPagesRange(await patch(id, { outline: deck(2) }), 'outline');
    await expectPagesRange(await patch(id, { outline: deck(31) }), 'outline');
    expect((await call(GET, 'GET', { params: { projectId: id } })).body?.outline).toHaveLength(3);
    const outline30 = await patch(id, { outline: deck(30) });
    expect(outline30.status).toBe(200);
    expect(outline30.body?.outline).toHaveLength(30);
  });

  it('AC-12-8: 已生成后回改第 1 步，第 2–4 步记入 stale_flags', async () => {
    const { id } = await project();
    const outline = [page('开场'), page('方法'), page('收束')];
    await patch(id, {
      scope: { focus_chapters: ['第1章'] },
      outline,
      template_id: 'candy_purple',
    });
    expect((await call(generate, 'POST', { params: { projectId: id } })).status).toBe(202);
    await flush();
    expect((await call(GET, 'GET', { params: { projectId: id } })).body).toMatchObject({
      status: 'succeeded',
      step: 'generate',
      stale_flags: {},
    });
    const edited = await patch(id, {
      step: 'scope',
      scope: { pages: 6, audience: '读书笔记', focus_chapters: ['第2章'] },
    });
    expect(edited.status).toBe(200);
    expect(edited.body).toMatchObject({
      step: 'scope',
      status: 'succeeded',
      template_id: 'candy_purple',
      scope: {
        book_title: '虚构书稿',
        audience: '读书笔记',
        pages: 6,
        focus_chapters: ['第2章'],
      },
      outline,
    });
    expect(edited.body?.stale_flags).toEqual({
      outline: true,
      template: true,
      generate: true,
    });
    expect((await call(GET, 'GET', { params: { projectId: id } })).body?.stale_flags).toEqual({
      outline: true,
      template: true,
      generate: true,
    });
  });

  it('AC-12-11: 模板候选恰好 3 套：糖果紫、水墨雅致、清爽蓝', async () => {
    const res = await call(templates, 'GET');
    const listed = res.body as unknown as { id: string; name: string }[];
    expect(res.status).toBe(200);
    expect(listed).toHaveLength(3);
    expect(listed.map((item) => item.id)).toEqual(['candy_purple', 'ink_wash', 'clear_blue']);
    expect(listed.map((item) => item.name)).toEqual(['糖果紫', '水墨雅致', '清爽蓝']);
  });

  it.fails('AC-12-11: 未选择模板时 template_id 为 null，PRD 要求默认糖果紫', async () => {
    const { id } = await project();
    const viewed = await call(GET, 'GET', { params: { projectId: id } });
    expect(viewed.status).toBe(200);
    expect(viewed.body?.template_id).toBe('candy_purple');
  });
});
