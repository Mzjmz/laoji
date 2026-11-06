/** PPT 调用层 × 未挂到 handlers.ts 的 mock。路径、请求体、错误 key。 */
import { beforeEach, describe, expect, it } from 'vitest';
import { createConversation } from '@/lib/chat/api';
import { server } from '@/mocks/node';
import { mockPpt, pptHandlers } from '@/mocks/ppt-handlers';
import { request } from '@/lib/api/client';
import * as ppt from '@/lib/ppt/api';
import { ApiError } from '@/lib/errors';

let CONV = '';
const page = (title: string) => ({ title, points: ['甲要点', '乙要点'] });

async function fail(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    return e as ApiError;
  }
  throw new Error('expected failure');
}

beforeEach(async () => {
  mockPpt.reset();
  server.use(...pptHandlers);
  const conv = await createConversation({ type: 'reading', book_title: '虚构书稿' });
  CONV = conv.id ?? '';
});

describe('ppt api', () => {
  it('AC-12-1 创建项目 POST /ppt/projects，停在范围第 1 步', async () => {
    const project = await ppt.createProject(CONV);
    expect(mockPpt.calls[0]).toEqual({
      method: 'POST',
      path: '/ppt/projects',
      body: { conversation_id: CONV },
    });
    expect(project).toMatchObject({
      conversation_id: CONV,
      step: 'scope',
      status: 'draft',
      template_id: 'candy_purple',
      scope: { book_title: '虚构书稿', audience: '团队分享', pages: 12, focus_chapters: [] },
      stale_flags: {},
      file_expires_at: null,
      download_url_expires_at: null,
      error: null,
    });
  });

  it('AC-12-2 大纲顺序 PATCH 后还在，回到范围也不丢', async () => {
    const created = await ppt.createProject(CONV);
    const outline = [page('丙'), page('乙'), page('甲')];
    expect((await ppt.saveOutline(created.id, { outline })).outline).toEqual(outline);
    expect(mockPpt.calls[1]).toEqual({
      method: 'PATCH',
      path: `/ppt/projects/${created.id}`,
      body: { outline },
    });
    const back = await ppt.saveOutline(created.id, { step: 'scope' });
    expect(back).toMatchObject({ step: 'scope', outline });
    expect((await ppt.getProject(created.id)).outline).toEqual(outline);
    expect(mockPpt.calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      'POST /ppt/projects',
      `PATCH /ppt/projects/${created.id}`,
      `PATCH /ppt/projects/${created.id}`,
      `GET /ppt/projects/${created.id}`,
    ]);
  });

  it('AC-12-11 模板列表恰好 3 套：糖果紫、水墨雅致、清爽蓝', async () => {
    const list = await ppt.listTemplates();
    expect(mockPpt.calls[0]).toEqual({ method: 'GET', path: '/ppt/templates' });
    expect(list.map((item) => [item.id, item.name])).toEqual([
      ['candy_purple', '糖果紫'],
      ['ink_wash', '水墨雅致'],
      ['clear_blue', '清爽蓝'],
    ]);
  });

  it('AC-12-6 大纲 POST /outline：502 为 ppt.failed，429 为 quota.exhausted', async () => {
    const created = await ppt.createProject(CONV);
    await ppt.saveOutline(created.id, {
      scope: { book_title: '虚构书稿', audience: '团队分享', pages: 12, focus_chapters: ['第1章'] },
    });
    mockPpt.fail('upstream');
    const upstream = await fail(ppt.generateOutline(created.id));
    expect(upstream).toMatchObject({ status: 502, code: 'AI_UPSTREAM_ERROR' });
    expect(ppt.pptError(upstream).key).toBe('ppt.failed');
    expect(ppt.pptError(upstream).text).toBe('生成失败，已退回次数');
    mockPpt.fail('quota');
    const quota = await fail(ppt.generateOutline(created.id));
    expect(quota).toMatchObject({
      status: 429,
      code: 'QUOTA_EXCEEDED',
      details: { key: 'qa_daily' },
    });
    expect(ppt.pptError(quota).key).toBe('quota.exhausted');
    const made = await ppt.generateOutline(created.id);
    expect(made.step).toBe('outline');
    expect(made.outline).toHaveLength(12);
    expect(
      mockPpt.calls.filter((call) => call.path.endsWith('/outline')).map((call) => call.method),
    ).toEqual(['POST', 'POST', 'POST']);
  });

  it('AC-12-4/5 页数越界为 ppt.pages_range；POST /generate 为 202；ppt_daily 用尽为 quota.exhausted', async () => {
    const created = await ppt.createProject(CONV);
    const short = await fail(ppt.saveOutline(created.id, { outline: [page('甲'), page('乙')] }));
    expect(short).toMatchObject({
      status: 400,
      code: 'VALIDATION_ERROR',
      details: { field: 'outline', reason: 'pages_range' },
    });
    expect(ppt.pptError(short)).toMatchObject({
      key: 'ppt.pages_range',
      text: '页数需在 3–30 之间',
    });
    const wide = await fail(
      ppt.saveOutline(created.id, {
        scope: { book_title: '虚构书稿', audience: '团队分享', pages: 31, focus_chapters: [] },
      }),
    );
    expect(ppt.pptError(wide).key).toBe('ppt.pages_range');
    expect((await ppt.getProject(created.id)).scope.pages).toBe(12);
    await ppt.saveOutline(created.id, {
      outline: [page('甲'), page('乙'), page('丙')],
      template_id: 'candy_purple',
    });
    const accepted = await ppt.generate(created.id);
    expect(accepted.status).toBe('generating');
    expect(mockPpt.calls.at(-1)).toEqual({
      method: 'POST',
      path: `/ppt/projects/${created.id}/generate`,
    });
    mockPpt.fail('quota');
    const denied = await fail(ppt.generate(created.id));
    expect(denied).toMatchObject({
      status: 429,
      code: 'QUOTA_EXCEEDED',
      details: { key: 'ppt_daily' },
    });
    expect(ppt.pptError(denied).key).toBe('quota.exhausted');
  });

  it('x-ppt-e2e：fail 时 generate 为 502 ppt.failed；complete 时下一次 GET 为 succeeded', async () => {
    const created = await ppt.createProject(CONV);
    await ppt.saveOutline(created.id, {
      outline: [page('甲'), page('乙'), page('丙')],
      template_id: 'ink_wash',
    });
    const denied = await fail(
      request('post', '/ppt/projects/{projectId}/generate', {
        params: { projectId: created.id },
        headers: { 'x-ppt-e2e': 'fail' },
      }),
    );
    expect(denied).toMatchObject({ status: 502, code: 'AI_UPSTREAM_ERROR' });
    expect(ppt.pptError(denied)).toMatchObject({
      key: 'ppt.failed',
      text: '生成失败，已退回次数',
    });
    expect((await ppt.getProject(created.id)).status).toBe('draft');

    const accepted = await ppt.generate(created.id);
    expect(accepted.status).toBe('generating');
    expect((await ppt.getProject(created.id)).status).toBe('generating');
    const done = await request<ppt.PptProject>('get', '/ppt/projects/{projectId}', {
      params: { projectId: created.id },
      headers: { 'x-ppt-e2e': 'complete' },
    });
    expect(done.status).toBe('succeeded');
    expect(Date.parse(String(done.download_url_expires_at))).toBeGreaterThan(Date.now());
  });

  it('x-ppt-e2e：expired 时 GET 为 succeeded，下载入口已过 7 天，文件仍在', async () => {
    const created = await ppt.createProject(CONV);
    await ppt.saveOutline(created.id, {
      outline: [page('甲'), page('乙'), page('丙')],
      template_id: 'candy_purple',
    });
    const accepted = await ppt.generate(created.id);
    expect(accepted.status).toBe('generating');
    const done = await request<ppt.PptProject>('get', '/ppt/projects/{projectId}', {
      params: { projectId: created.id },
      headers: { 'x-ppt-e2e': 'expired' },
    });
    const day = 86_400_000;
    expect(done.status).toBe('succeeded');
    expect(Date.parse(String(done.download_url_expires_at))).toBeLessThan(Date.now() - 7 * day);
    expect(Date.parse(String(done.file_expires_at))).toBeGreaterThan(Date.now());
  });

  it('x-ppt-e2e：quota 时 ppt_daily 已用 3 次且剩余 0，没有这个头时仍是夹具剩余', async () => {
    const quota = await request<{
      items?: { key?: string; used?: number; remaining?: number; limit?: number }[];
    }>('get', '/quota', { headers: { 'x-ppt-e2e': 'quota' } });
    expect(quota.items?.find((row) => row.key === 'ppt_daily')).toMatchObject({
      used: 3,
      remaining: 0,
      limit: 3,
    });
    const plain = await request<{ items?: { key?: string; remaining?: number }[] }>(
      'get',
      '/quota',
    );
    expect(plain.items?.find((row) => row.key === 'ppt_daily')?.remaining).toBe(2);
  });

  it('AC-12-5 调用层不提供下载方法，mock 也不挂下载路由', () => {
    expect('download' in ppt).toBe(false);
    expect(pptHandlers.some((handler) => String(handler.info.path).includes('download'))).toBe(
      false,
    );
  });
});
