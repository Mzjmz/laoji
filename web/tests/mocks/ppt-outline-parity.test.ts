/** T58-04：POST /outline 的空章节与越界页数跟服务端 outline 前置一致。 */
import { beforeEach, describe, expect, it } from 'vitest';
import { createConversation } from '@/lib/chat/api';
import { ApiError } from '@/lib/errors';
import { server } from '@/mocks/node';
import { mockPpt, pptHandlers } from '@/mocks/ppt-handlers';
import * as ppt from '@/lib/ppt/api';

const firstPage = { title: '第1页', points: ['要点一', '要点二'] };

async function fail(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    return e as ApiError;
  }
  throw new Error('expected failure');
}

async function project() {
  const conv = await createConversation({ type: 'reading', book_title: '虚构书稿' });
  return ppt.createProject(conv.id ?? '');
}

beforeEach(() => {
  mockPpt.reset();
  server.use(...pptHandlers);
});

describe('POST /ppt/projects/:id/outline', () => {
  it('AC-12-2 空 focus_chapters 为 min_items_1，不写大纲，不消耗 fault', async () => {
    const created = await project();
    mockPpt.fail('upstream');
    const empty = await fail(ppt.generateOutline(created.id));
    expect(empty).toMatchObject({
      status: 400,
      code: 'VALIDATION_ERROR',
      details: { field: 'scope.focus_chapters', reason: 'min_items_1' },
    });
    expect(await ppt.getProject(created.id)).toMatchObject({ step: 'scope' });
    expect((await ppt.getProject(created.id)).outline).toBeUndefined();

    await ppt.saveOutline(created.id, {
      scope: { ...created.scope, focus_chapters: ['第1章'] },
    });
    const upstream = await fail(ppt.generateOutline(created.id));
    expect(upstream).toMatchObject({ status: 502, code: 'AI_UPSTREAM_ERROR' });
    const still = await ppt.getProject(created.id);
    expect(still.step).toBe('scope');
    expect(still.outline).toBeUndefined();
  });

  it('AC-12-4 页数 2 与 31 为 scope.pages pages_range，先于空章节，且不消耗 fault', async () => {
    const created = await project();
    await ppt.saveOutline(created.id, {
      scope: { ...created.scope, focus_chapters: ['第1章'] },
    });
    mockPpt.fail('quota');
    mockPpt.setScopePages(created.id, 2);
    const low = await fail(ppt.generateOutline(created.id));
    expect(low).toMatchObject({
      status: 400,
      code: 'VALIDATION_ERROR',
      details: { field: 'scope.pages', reason: 'pages_range' },
    });

    mockPpt.setScopePages(created.id, 31);
    const high = await fail(ppt.generateOutline(created.id));
    expect(high).toMatchObject({
      status: 400,
      details: { field: 'scope.pages', reason: 'pages_range' },
    });
    const kept = await ppt.getProject(created.id);
    expect(kept.scope.pages).toBe(31);
    expect(kept.step).toBe('scope');
    expect(kept.outline).toBeUndefined();

    await ppt.saveOutline(created.id, { scope: { ...created.scope, focus_chapters: [] } });
    mockPpt.setScopePages(created.id, 2);
    const both = await fail(ppt.generateOutline(created.id));
    expect(both).toMatchObject({
      details: { field: 'scope.pages', reason: 'pages_range' },
    });

    mockPpt.setScopePages(created.id, 3);
    await ppt.saveOutline(created.id, {
      scope: { ...created.scope, focus_chapters: ['第1章'], pages: 3 },
    });
    const quota = await fail(ppt.generateOutline(created.id));
    expect(quota).toMatchObject({
      status: 429,
      code: 'QUOTA_EXCEEDED',
      details: { key: 'qa_daily' },
    });
    expect((await ppt.getProject(created.id)).outline).toBeUndefined();

    const three = await ppt.generateOutline(created.id);
    expect(three.outline).toHaveLength(3);
    expect(three.outline?.[0]).toEqual(firstPage);

    mockPpt.setScopePages(created.id, 30);
    const thirty = await ppt.generateOutline(created.id);
    expect(thirty.outline).toHaveLength(30);
    expect(thirty.step).toBe('outline');
  });

  it('AC-12-2 选章后大纲页数与标题不变；清空章节再生成保留旧大纲', async () => {
    const created = await project();
    const blocked = await fail(
      ppt.saveOutline(created.id, { scope: { ...created.scope, pages: 2 } }),
    );
    expect(blocked).toMatchObject({
      status: 400,
      details: { field: 'scope.pages', reason: 'pages_range' },
    });
    expect((await ppt.getProject(created.id)).scope.pages).toBe(12);

    const wide = await fail(
      ppt.saveOutline(created.id, { scope: { ...created.scope, pages: 31 } }),
    );
    expect(wide).toMatchObject({ details: { field: 'scope.pages', reason: 'pages_range' } });

    await ppt.saveOutline(created.id, {
      scope: { ...created.scope, focus_chapters: ['第1章', '第2章'], pages: 8 },
    });
    const made = await ppt.generateOutline(created.id);
    expect(made).toMatchObject({ step: 'outline', stale_flags: {} });
    expect(made.outline).toHaveLength(8);
    expect(made.outline?.[0]).toEqual(firstPage);
    expect(made.outline?.[7]?.title).toBe('第8页');

    await ppt.saveOutline(created.id, { scope: { ...made.scope, focus_chapters: [] } });
    const again = await fail(ppt.generateOutline(created.id));
    expect(again).toMatchObject({
      status: 400,
      details: { field: 'scope.focus_chapters', reason: 'min_items_1' },
    });
    const kept = await ppt.getProject(created.id);
    expect(kept.outline).toHaveLength(8);
    expect(kept.step).toBe('outline');
    expect(kept.scope.focus_chapters).toEqual([]);
  });

  it('项目不存在仍是 404', async () => {
    const missing = await fail(ppt.generateOutline(crypto.randomUUID()));
    expect(missing).toMatchObject({ status: 404, code: 'NOT_FOUND' });
  });
});
