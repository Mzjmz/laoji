/**
 * PPT MSW 与服务端项目/生成守卫对齐。
 * AC-12-8：未选模板、过期未确认不能生成，不进入 generating。
 * AC-12-3：回到范围后大纲还在。AC-12-11：未点选时模板仍显示糖果紫，生成要求已选。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { createConversation } from '@/lib/chat/api';
import { request } from '@/lib/api/client';
import { ApiError } from '@/lib/errors';
import { server } from '@/mocks/node';
import { mockPpt, pptHandlers } from '@/mocks/ppt-handlers';
import * as ppt from '@/lib/ppt/api';

const page = (title: string) => ({ title, points: ['甲要点', '乙要点'] });
const outline = [page('开场'), page('方法'), page('收束')];

async function fail(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    return e as ApiError;
  }
  throw new Error('expected failure');
}

async function reading(book = '虚构书稿') {
  const conv = await createConversation({ type: 'reading', book_title: book });
  return conv.id ?? '';
}

beforeEach(() => {
  mockPpt.reset();
  server.use(...pptHandlers);
});

describe('ppt msw parity', () => {
  it('AC-12-3 非读书会话与未知会话不能建项目，读书会话带上书名', async () => {
    const chat = await createConversation({ type: 'chat' });
    const denied = await fail(ppt.createProject(chat.id ?? ''));
    expect(denied).toMatchObject({
      status: 400,
      code: 'VALIDATION_ERROR',
      details: { field: 'conversation_id', reason: 'not_reading' },
    });
    const missing = await fail(ppt.createProject('00000000-0000-4000-8000-0000000000c1'));
    expect(missing).toMatchObject({ status: 404, code: 'NOT_FOUND' });
    const bad = await fail(ppt.createProject('not-a-uuid'));
    expect(bad).toMatchObject({
      status: 400,
      code: 'VALIDATION_ERROR',
      details: { field: 'conversation_id', reason: 'must_be_uuid' },
    });
    const project = await ppt.createProject(await reading('深度工作'));
    expect(project).toMatchObject({
      step: 'scope',
      status: 'draft',
      template_id: 'candy_purple',
      stale_flags: {},
      scope: { book_title: '深度工作', audience: '团队分享', pages: 12, focus_chapters: [] },
    });
    expect(project).not.toHaveProperty('outline');
  });

  it('AC-12-3 空 body 与未到达的 step 为 400，项目不变', async () => {
    const id = (await ppt.createProject(await reading())).id;
    const empty = await fail(ppt.saveOutline(id, {}));
    expect(empty).toMatchObject({
      status: 400,
      code: 'VALIDATION_ERROR',
      details: { field: 'body', reason: 'empty' },
    });
    for (const step of ['outline', 'template', 'generate'] as const) {
      const denied = await fail(ppt.saveOutline(id, { step }));
      expect(denied).toMatchObject({
        status: 400,
        code: 'VALIDATION_ERROR',
        details: { field: 'step', reason: 'not_reached' },
      });
    }
    expect(await ppt.getProject(id)).toMatchObject({
      step: 'scope',
      status: 'draft',
      template_id: 'candy_purple',
      stale_flags: {},
    });
  });

  it('AC-12-8 无大纲、未选模板、过期未确认都不能生成，状态与额度路径不变', async () => {
    const id = (await ppt.createProject(await reading())).id;
    const noOutline = await fail(ppt.generate(id));
    expect(noOutline).toMatchObject({
      status: 400,
      code: 'VALIDATION_ERROR',
      details: { field: 'outline', reason: 'required' },
    });
    expect((await ppt.getProject(id)).status).toBe('draft');

    await ppt.saveOutline(id, { outline });
    const noTemplate = await fail(ppt.generate(id));
    expect(noTemplate).toMatchObject({
      status: 400,
      code: 'VALIDATION_ERROR',
      details: { field: 'template_id', reason: 'required' },
    });
    expect((await ppt.getProject(id)).status).toBe('draft');

    const ready = await ppt.saveOutline(id, { template_id: 'candy_purple', step: 'template' });
    expect(ready.template_id).toBe('candy_purple');
    expect(ready.stale_flags).toEqual({});
    const accepted = await ppt.generate(id);
    expect(accepted.status).toBe('generating');

    const done = await request<ppt.PptProject>('get', '/ppt/projects/{projectId}', {
      params: { projectId: id },
      headers: { 'x-ppt-e2e': 'complete' },
    });
    expect(done).toMatchObject({ status: 'succeeded', step: 'generate', stale_flags: {} });

    const edited = await ppt.saveOutline(id, {
      scope: {
        book_title: '虚构书稿',
        audience: '读书笔记',
        pages: 12,
        focus_chapters: [],
      },
    });
    expect(edited.stale_flags).toEqual({ outline: true, template: true, generate: true });
    expect(edited.status).toBe('succeeded');
    const blocked = await fail(ppt.generate(id));
    expect(blocked).toMatchObject({
      status: 400,
      code: 'VALIDATION_ERROR',
      details: { field: 'stale_flags', reason: 'needs_confirm' },
    });
    expect(await ppt.getProject(id)).toMatchObject({
      status: 'succeeded',
      stale_flags: { outline: true, template: true, generate: true },
      scope: { audience: '读书笔记' },
      outline,
    });
  });

  it('AC-12-3 改范围后再确认大纲会清掉 outline 标记，回到范围数据还在', async () => {
    const id = (await ppt.createProject(await reading())).id;
    await ppt.saveOutline(id, { outline, template_id: 'ink_wash' });
    const stale = await ppt.saveOutline(id, {
      scope: {
        book_title: '虚构书稿',
        audience: '面试准备',
        pages: 8,
        focus_chapters: [],
      },
    });
    expect(stale.stale_flags).toEqual({ outline: true, template: true });
    const confirmed = await ppt.saveOutline(id, { outline, step: 'outline' });
    expect(confirmed.stale_flags).toEqual({ template: true });
    const back = await ppt.saveOutline(id, { step: 'scope' });
    expect(back).toMatchObject({
      step: 'scope',
      outline,
      template_id: 'ink_wash',
      scope: { audience: '面试准备', pages: 8, book_title: '虚构书稿' },
      stale_flags: { template: true },
    });
  });

  it('AC-12-11 未知模板拒绝，未选时响应仍是糖果紫', async () => {
    const id = (await ppt.createProject(await reading())).id;
    expect((await ppt.getProject(id)).template_id).toBe('candy_purple');
    const unknown = await fail(ppt.saveOutline(id, { template_id: 'not_a_template' }));
    expect(unknown).toMatchObject({
      status: 400,
      code: 'VALIDATION_ERROR',
      details: { field: 'template_id', reason: 'invalid_enum' },
    });
    expect((await ppt.getProject(id)).template_id).toBe('candy_purple');
    const picked = await ppt.saveOutline(id, { template_id: 'clear_blue' });
    expect(picked.template_id).toBe('clear_blue');
  });
});
