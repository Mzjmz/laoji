import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GET, PATCH } from '@/app/api/v1/ppt/projects/[projectId]/route';
import { POST as create } from '@/app/api/v1/ppt/projects/route';
import { codePointLength } from '@/lib/code-point-length';
import { COPY } from '@/lib/generated/error-map';
import { setPptDb, PptDb } from '@/server/ppt/projects';
import { UID } from '../kb/helpers';
import { call, installMemDeps } from '../kb/route-helpers';

/**
 * AC-G-11 / AC-12-4 on the outline save route
 * PATCH /ppt/projects/{projectId} (openapi updatePptProject, 「保存大纲」).
 *
 * PRD F12: title ≤40 code points, point ≤80 code points. Page counts 2 and 31
 * use appendix F `ppt.pages_range`; 3 and 30 are allowed. 😀 is one code point
 * and two UTF-16 code units. There is no appendix F key for an over-long
 * outline title or point; a rejection is VALIDATION_ERROR
 * `max_length_40` / `max_length_80`.
 *
 * DEFECT: title 41 and point 81 are accepted. `outlineOf` uses TITLE_MAX=60 and
 * POINT_MAX=120, matching api/openapi.yaml OutlinePage, not PRD 40/80.
 * POST /ppt/projects/{id}/outline `coerce` cuts at those same 60/120 caps, so a
 * model title of 41 or a point of 81 is stored. Product code is unchanged.
 * This file does not recreate scope-outline.test.ts.
 */
const st = installMemDeps();
beforeEach(() => setPptDb(new PptDb()));
afterEach(() => setPptDb(null));

const EMOJI = '😀';
/** `n` code points ending in an emoji. UTF-16 length is `n + 1`. */
const cps = (n: number) => '字'.repeat(n - 1) + EMOJI;

const patch = (id: string, body: unknown) =>
  call(PATCH, 'PATCH', { params: { projectId: id }, body });

const page = (title: string, point = '要点甲') => ({ title, points: [point, '要点乙'] });
const deck = (n: number) => Array.from({ length: n }, (_, i) => page(`第${i + 1}页`));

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

function expectPagesRange(
  res: Awaited<ReturnType<typeof patch>>,
  field: 'outline' | 'scope.pages',
) {
  expect(res.status).toBe(400);
  expect(res.body).toMatchObject({
    code: 'VALIDATION_ERROR',
    message: COPY['ppt.pages_range'],
    details: { field, reason: 'pages_range' },
  });
}

describe('PPT outline limits', () => {
  it('AC-G-11: 大纲标题 40 个码点（含 emoji）可以提交', async () => {
    const id = await project();
    const title = cps(40);
    expect(codePointLength(title)).toBe(40);
    expect(title.length).toBe(41);
    const outline = [page(title), page(title), page(title)];
    const res = await patch(id, { outline });
    expect(res.status).toBe(200);
    expect(res.body?.outline).toEqual(outline);
  });

  // DEFECT: PRD F12 / AC-G-11 大纲标题 ≤40 码点。41 应拒绝。
  // outlineOf TITLE_MAX=60（openapi OutlinePage.title maxLength 60）接受了这一条。
  it.fails('AC-G-11: 大纲标题 41 个码点（含 emoji）提交被拒绝', async () => {
    const id = await project();
    const title = cps(41);
    expect(codePointLength(title)).toBe(41);
    expect(title.length).toBe(42);
    const res = await patch(id, { outline: [page(title), page('开场'), page('收束')] });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({
      code: 'VALIDATION_ERROR',
      message: '参数不正确',
      details: { field: 'outline[0].title', reason: 'max_length_40' },
    });
    expect(await call(GET, 'GET', { params: { projectId: id } })).not.toHaveProperty(
      'body.outline',
    );
  });

  it('AC-G-11: 大纲要点 80 个码点（含 emoji）可以提交', async () => {
    const id = await project();
    const point = cps(80);
    expect(codePointLength(point)).toBe(80);
    expect(point.length).toBe(81);
    const outline = [page('开场', point), page('方法', point), page('收束', point)];
    const res = await patch(id, { outline });
    expect(res.status).toBe(200);
    expect(res.body?.outline).toEqual(outline);
  });

  // DEFECT: PRD F12 / AC-G-11 大纲要点 ≤80 码点。81 应拒绝。
  // outlineOf POINT_MAX=120（openapi OutlinePage.points maxLength 120）接受了这一条。
  it.fails('AC-G-11: 大纲要点 81 个码点（含 emoji）提交被拒绝', async () => {
    const id = await project();
    const point = cps(81);
    expect(codePointLength(point)).toBe(81);
    expect(point.length).toBe(82);
    const res = await patch(id, { outline: [page('开场', point), page('方法'), page('收束')] });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({
      code: 'VALIDATION_ERROR',
      message: '参数不正确',
      details: { field: 'outline[0].points[0]', reason: 'max_length_80' },
    });
    expect(await call(GET, 'GET', { params: { projectId: id } })).not.toHaveProperty(
      'body.outline',
    );
  });

  it('AC-12-4: 大纲 2 页与 31 页为 ppt.pages_range，3 页与 30 页可以通过', async () => {
    const id = await project();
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

  it('AC-12-4: 范围页数 2 与 31 为 ppt.pages_range，3 与 30 可以通过', async () => {
    const id = await project();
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
  });
});
