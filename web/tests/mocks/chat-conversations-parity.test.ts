/** MSW POST/PATCH /conversations 与服务端 conversations.ts 的状态码和 details 对齐。不跑真实模型。 */
import { describe, expect, it } from 'vitest';
import { mockChat } from '@/mocks/fe-b-chat';
import { mockKnowledge } from '@/mocks/fe-b-knowledge';

const MISSING = '44444444-4444-4444-8444-444444444444';

function post(body: unknown) {
  return fetch('http://localhost/api/v1/conversations', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}
function postRaw(body: string) {
  return fetch('http://localhost/api/v1/conversations', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
  });
}
function patch(id: string, body: unknown) {
  return fetch(`http://localhost/api/v1/conversations/${id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function bodyOf(res: Response) {
  return (await res.json()) as {
    code?: string;
    title?: string | null;
    type?: string;
    use_kb?: boolean;
    book_title?: string | null;
    book_author?: string | null;
    space_scope?: { mode?: string; space_id?: string; category_ids?: string[] };
    updated_at?: string;
    details?: { field?: string; reason?: string; resource?: string };
    id?: string;
  };
}

async function expectInvalid(
  res: Response,
  field: string,
  reason: string,
  extra?: Record<string, string>,
) {
  expect(res.status).toBe(400);
  const body = await bodyOf(res);
  expect(body.code).toBe('VALIDATION_ERROR');
  expect(body.details).toEqual({ field, reason, ...extra });
}

describe('POST /conversations 与服务端对齐', () => {
  it('AC-10 非 reading 带 book_title 或 book_author 返回 not_allowed，不建会话', async () => {
    await expectInvalid(
      await post({ type: 'chat', book_title: '书' }),
      'book_title',
      'not_allowed',
    );
    await expectInvalid(
      await post({ type: 'qa', book_author: '作者' }),
      'book_title',
      'not_allowed',
    );
    await expectInvalid(
      await post({ type: 'chat', book_title: null, book_author: '作者' }),
      'book_title',
      'not_allowed',
    );
    expect(mockChat.state.convs).toHaveLength(0);
  });

  it('缺 type、非法 type、use_kb 非布尔、坏 JSON', async () => {
    await expectInvalid(await post({}), 'type', 'required');
    await expectInvalid(await post({ type: 'note' }), 'type', 'invalid_enum');
    await expectInvalid(await post({ type: 1 }), 'type', 'invalid_enum');
    await expectInvalid(await post({ type: 'chat', use_kb: 'yes' }), 'use_kb', 'must_be_boolean');
    await expectInvalid(await post({ type: 'qa', use_kb: 'yes' }), 'use_kb', 'must_be_boolean');
    await expectInvalid(await postRaw(''), 'body', 'required');
    await expectInvalid(await postRaw('{'), 'body', 'invalid_json');
    await expectInvalid(await postRaw('[]'), 'body', 'must_be_object');
    expect(mockChat.state.convs).toHaveLength(0);
  });

  it('AC-10 缺省 space_scope 为 all；mode、数量、不存在的空间或分类', async () => {
    const chat = await bodyOf(await post({ type: 'chat' }));
    expect(chat.space_scope).toEqual({ mode: 'all' });
    expect(chat.title).toBeNull();
    expect(chat.use_kb).toBe(false);

    const space = mockKnowledge.state.spaces[0];
    const category = mockKnowledge.state.categories[0];
    if (!space?.id || !category?.id) throw new Error('知识库种子缺少空间或分类');
    const scoped = await bodyOf(
      await post({ type: 'chat', space_scope: { mode: 'space', space_id: space.id } }),
    );
    expect(scoped.space_scope).toEqual({ mode: 'space', space_id: space.id });

    await expectInvalid(
      await post({ type: 'qa', space_scope: { mode: 'space', space_id: MISSING } }),
      'space_scope.space_id',
      'not_found',
    );
    await expectInvalid(
      await post({ type: 'qa', space_scope: { mode: 'space' } }),
      'space_scope.space_id',
      'must_be_uuid',
    );
    await expectInvalid(
      await post({ type: 'qa', space_scope: { mode: 'nope' } }),
      'space_scope.mode',
      'invalid_enum',
    );
    await expectInvalid(
      await post({ type: 'qa', space_scope: {} }),
      'space_scope.mode',
      'required',
    );
    await expectInvalid(
      await post({ type: 'qa', space_scope: [] }),
      'space_scope',
      'must_be_object',
    );
    await expectInvalid(
      await post({ type: 'qa', space_scope: { mode: 'categories', category_ids: [] } }),
      'space_scope.category_ids',
      'min_items_1',
    );
    const tooMany = Array.from(
      { length: 51 },
      (_, i) => `55555555-5555-4555-8555-${String(i).padStart(12, '0')}`,
    );
    await expectInvalid(
      await post({ type: 'qa', space_scope: { mode: 'categories', category_ids: tooMany } }),
      'space_scope.category_ids',
      'max_items_50',
    );
    await expectInvalid(
      await post({ type: 'qa', space_scope: { mode: 'categories', category_ids: ['bad'] } }),
      'space_scope.category_ids[0]',
      'must_be_uuid',
    );
    await expectInvalid(
      await post({ type: 'qa', space_scope: { mode: 'categories', category_ids: [MISSING] } }),
      'space_scope.category_ids[0]',
      'not_found',
    );
    const cats = await bodyOf(
      await post({
        type: 'chat',
        space_scope: { mode: 'categories', category_ids: [category.id] },
      }),
    );
    expect(cats.space_scope).toEqual({ mode: 'categories', category_ids: [category.id] });
    // 服务端丢掉这个 space_id。问老己把它和分类一起提交，并断言 mock 留着。
    const kept = await bodyOf(
      await post({
        type: 'chat',
        space_scope: { mode: 'categories', space_id: space.id, category_ids: [category.id] },
      }),
    );
    expect(kept.space_scope).toEqual({
      mode: 'categories',
      category_ids: [category.id],
      space_id: space.id,
    });
  });

  it('AC-11-1 读书 title 为 null，书名作者按码点，超长带 max_length_50', async () => {
    await expectInvalid(await post({ type: 'reading' }), 'book_title', 'required');
    await expectInvalid(
      await post({ type: 'reading', book_title: '   ' }),
      'book_title',
      'min_length_1',
    );
    await expectInvalid(
      await post({ type: 'reading', book_title: 1 }),
      'book_title',
      'must_be_string',
    );
    const astral = '\u{20BB7}';
    await expectInvalid(
      await post({ type: 'reading', book_title: `${'书'.repeat(50)}${astral}` }),
      'book_title',
      'max_length_50',
    );
    await expectInvalid(
      await post({
        type: 'reading',
        book_title: '虚构书名',
        book_author: `${'人'.repeat(50)}${astral}`,
      }),
      'book_author',
      'max_length_50',
    );
    expect(mockChat.state.convs).toHaveLength(0);
    const title50 = `${'书'.repeat(49)}${astral}`;
    const author50 = `${'人'.repeat(49)}${astral}`;
    const res = await post({
      type: 'reading',
      book_title: `  ${title50}  `,
      book_author: `  ${author50}  `,
    });
    expect(res.status).toBe(201);
    const reading = await bodyOf(res);
    expect(reading).toMatchObject({
      type: 'reading',
      title: null,
      use_kb: false,
      book_title: title50,
      book_author: author50,
      space_scope: { mode: 'all' },
    });
    expect(mockChat.state.convs[0]?.title).toBeNull();
  });

  it('qa 未传或传入 false 的 use_kb 仍为 true（PM 裁定，服务端缺省 false，不改）', async () => {
    const omitted = await bodyOf(await post({ type: 'qa' }));
    expect(omitted.use_kb).toBe(true);
    expect(omitted.space_scope).toEqual({ mode: 'all' });
    const off = await bodyOf(await post({ type: 'qa', use_kb: false }));
    expect(off.use_kb).toBe(true);
    const on = await bodyOf(await post({ type: 'chat', use_kb: true }));
    expect(on.use_kb).toBe(true);
  });
});

describe('PATCH /conversations/:id 与服务端对齐', () => {
  it('AC-10-1 标题 trim、50 个码点成功，空白和 51 个码点 400', async () => {
    const created = await bodyOf(await post({ type: 'chat' }));
    const id = created.id ?? '';
    const face = '😀';
    const fifty = `${'名'.repeat(49)}${face}`;
    const ok = await patch(id, { title: `  ${fifty}  ` });
    expect(ok.status).toBe(200);
    expect(await bodyOf(ok)).toMatchObject({ title: fifty });

    await expectInvalid(await patch(id, { title: '' }), 'title', 'min_length_1');
    await expectInvalid(await patch(id, { title: '   ' }), 'title', 'min_length_1');
    await expectInvalid(await patch(id, { title: 1 }), 'title', 'must_be_string');
    await expectInvalid(await patch(id, { title: `${fifty}\uD83D` }), 'title', 'max_length_50', {
      resource: 'conversation',
    });
    expect(mockChat.state.convs.find((c) => c.id === id)?.title).toBe(fifty);
  });

  it('AC-10 use_kb 与 space_scope 校验；空 PATCH 不改 updated_at；未知会话 404', async () => {
    const created = await bodyOf(await post({ type: 'chat', use_kb: true }));
    const id = created.id ?? '';
    const before = created.updated_at;
    const same = await patch(id, {});
    expect(same.status).toBe(200);
    expect(await bodyOf(same)).toMatchObject({
      id,
      use_kb: true,
      title: null,
      updated_at: before,
      space_scope: { mode: 'all' },
    });

    await expectInvalid(await patch(id, { use_kb: 'yes' }), 'use_kb', 'must_be_boolean');
    expect(mockChat.state.convs.find((c) => c.id === id)?.use_kb).toBe(true);
    const off = await bodyOf(await patch(id, { use_kb: false }));
    expect(off.use_kb).toBe(false);

    await expectInvalid(
      await patch(id, { space_scope: { mode: 'space', space_id: MISSING } }),
      'space_scope.space_id',
      'not_found',
    );
    expect(mockChat.state.convs.find((c) => c.id === id)?.space_scope).toEqual({ mode: 'all' });

    const category = mockKnowledge.state.categories[0];
    if (!category?.id) throw new Error('知识库种子缺少分类');
    const next = await bodyOf(
      await patch(id, { space_scope: { mode: 'categories', category_ids: [category.id] } }),
    );
    expect(next.space_scope).toEqual({ mode: 'categories', category_ids: [category.id] });

    const missing = await patch(MISSING, { title: '无' });
    expect(missing.status).toBe(404);
    expect((await bodyOf(missing)).code).toBe('NOT_FOUND');
  });
});
