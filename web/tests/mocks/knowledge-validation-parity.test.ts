/** T56-04：知识库 MSW 六类校验与服务端 {field, reason} 一致。条目超长带 resource=entry。 */
import { beforeEach, describe, expect, it } from 'vitest';
import { mockKnowledge } from '@/mocks/fe-b-knowledge';

type Json = {
  code?: string;
  details?: Record<string, unknown>;
  name?: string;
  id?: string;
  title?: string;
  question?: string;
  version?: number;
};

const api = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(`http://localhost/api/v1${path}`, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, json: (text ? JSON.parse(text) : null) as Json | null };
};

const expectValidation = (
  res: { status: number; json: Json | null },
  details: Record<string, unknown>,
) => {
  expect(res.status).toBe(400);
  expect(res.json?.code).toBe('VALIDATION_ERROR');
  expect(res.json?.details).toEqual(details);
};

beforeEach(() => {
  mockKnowledge.reset();
});

const space = () => {
  const row = mockKnowledge.state.spaces[0];
  if (!row?.id) throw new Error('missing space');
  return row;
};
const categories = () => mockKnowledge.state.categories.filter((c) => c.space_id === space().id);

describe('PATCH /spaces/:id 名称', () => {
  it('trim 后写入；空、超 20 码点、非字符串为 400', async () => {
    const id = space().id!;
    const ok = await api('PATCH', `/spaces/${id}`, { name: '  数仓练习  ' });
    expect(ok.status).toBe(200);
    expect(ok.json?.name).toBe('数仓练习');
    expect(space().name).toBe('数仓练习');

    const blank = await api('PATCH', `/spaces/${id}`, { name: '   ' });
    expectValidation(blank, { field: 'name', reason: 'min_length_1' });
    const empty = await api('PATCH', `/spaces/${id}`, { name: '' });
    expectValidation(empty, { field: 'name', reason: 'min_length_1' });
    expect(space().name).toBe('数仓练习');

    const emoji = '😀'.repeat(20);
    expect([...emoji].length).toBe(20);
    expect(emoji.length).toBe(40);
    const twenty = await api('PATCH', `/spaces/${id}`, { name: emoji });
    expect(twenty.status).toBe(200);
    expect(twenty.json?.name).toBe(emoji);

    const over = await api('PATCH', `/spaces/${id}`, { name: `${'中'.repeat(20)}中` });
    expectValidation(over, { field: 'name', reason: 'max_length_20' });
    const overEmoji = await api('PATCH', `/spaces/${id}`, { name: `${emoji}中` });
    expectValidation(overEmoji, { field: 'name', reason: 'max_length_20' });
    expect(space().name).toBe(emoji);

    const bad = await api('PATCH', `/spaces/${id}`, { name: 1 });
    expectValidation(bad, { field: 'name', reason: 'must_be_string' });
  });
});

describe('POST /spaces/:id/categories 名称', () => {
  it('trim 后创建；空与超长不入库', async () => {
    const id = space().id!;
    const before = categories().length;
    const ok = await api('POST', `/spaces/${id}/categories`, { name: '  调度  ' });
    expect(ok.status).toBe(201);
    expect(ok.json?.name).toBe('调度');
    expect(categories().map((c) => c.name)).toContain('调度');

    const blank = await api('POST', `/spaces/${id}/categories`, { name: '  ' });
    expectValidation(blank, { field: 'name', reason: 'min_length_1' });
    const over = await api('POST', `/spaces/${id}/categories`, { name: '类'.repeat(21) });
    expectValidation(over, { field: 'name', reason: 'max_length_20' });
    const bad = await api('POST', `/spaces/${id}/categories`, { name: null });
    expectValidation(bad, { field: 'name', reason: 'must_be_string' });
    expect(categories()).toHaveLength(before + 1);

    const max = await api('POST', `/spaces/${id}/categories`, { name: '类'.repeat(20) });
    expect(max.status).toBe(201);
    expect(max.json?.name).toBe('类'.repeat(20));
  });
});

describe('PATCH /categories/:id 名称', () => {
  it('trim 后改名；空与超长保持原名', async () => {
    const cat = categories()[0]!;
    const ok = await api('PATCH', `/categories/${cat.id}`, { name: '  建模  ' });
    expect(ok.status).toBe(200);
    expect(ok.json?.name).toBe('建模');
    expect(cat.name).toBe('建模');

    const blank = await api('PATCH', `/categories/${cat.id}`, { name: ' ' });
    expectValidation(blank, { field: 'name', reason: 'min_length_1' });
    const over = await api('PATCH', `/categories/${cat.id}`, { name: '名'.repeat(21) });
    expectValidation(over, { field: 'name', reason: 'max_length_20' });
    expect(cat.name).toBe('建模');

    const twenty = '名'.repeat(20);
    const max = await api('PATCH', `/categories/${cat.id}`, { name: twenty });
    expect(max.status).toBe(200);
    expect(cat.name).toBe(twenty);
  });
});

describe('PUT /spaces/:id/categories/order', () => {
  it('非数组、集合不一致、非法 id 为 400；全排列 204', async () => {
    const id = space().id!;
    const ids = categories().map((c) => c.id!);
    expect(ids.length).toBeGreaterThan(1);

    const notArray = await api('PUT', `/spaces/${id}/categories/order`, { category_ids: 'x' });
    expectValidation(notArray, { field: 'category_ids', reason: 'must_be_array' });
    const missing = await api('PUT', `/spaces/${id}/categories/order`, {});
    expectValidation(missing, { field: 'category_ids', reason: 'must_be_array' });

    const partial = await api('PUT', `/spaces/${id}/categories/order`, { category_ids: [ids[0]] });
    expectValidation(partial, { field: 'category_ids', reason: 'must_match_space_categories' });
    const dup = await api('PUT', `/spaces/${id}/categories/order`, {
      category_ids: [ids[0], ids[0]],
    });
    expectValidation(dup, { field: 'category_ids', reason: 'must_match_space_categories' });

    const other = '00000000-0000-4000-8000-0000000000aa';
    const foreign = await api('PUT', `/spaces/${id}/categories/order`, {
      category_ids: [ids[0], other],
    });
    expectValidation(foreign, { field: 'category_ids', reason: 'must_match_space_categories' });

    const badId = await api('PUT', `/spaces/${id}/categories/order`, { category_ids: ['nope'] });
    expectValidation(badId, { field: 'category_ids[0]', reason: 'must_be_uuid' });

    const gone = await api('PUT', `/spaces/${other}/categories/order`, { category_ids: ids });
    expect(gone.status).toBe(404);
    expect(gone.json?.code).toBe('NOT_FOUND');

    const reversed = [...ids].reverse();
    const ok = await api('PUT', `/spaces/${id}/categories/order`, { category_ids: reversed });
    expect(ok.status).toBe(204);
    expect(ok.json).toBeNull();
    const ordered = categories()
      .slice()
      .sort((a, b) => a.sort! - b.sort!)
      .map((c) => c.id);
    expect(ordered).toEqual(reversed);
  });
});

describe('DELETE /categories/:id mode=move', () => {
  it('目标为自身返回 same_as_source，分类和条目都不动', async () => {
    const [source, target] = categories();
    if (!source?.id || !target?.id) throw new Error('missing categories');
    const entry = mockKnowledge.state.entries.find((e) => e.category_id === source.id);
    if (!entry) throw new Error('missing entry');

    const self = await api('DELETE', `/categories/${source.id}`, {
      mode: 'move',
      target_category_id: source.id,
    });
    expectValidation(self, { field: 'target_category_id', reason: 'same_as_source' });
    expect(categories().some((c) => c.id === source.id)).toBe(true);
    expect(entry.category_id).toBe(source.id);
    expect(entry.deleted).toBeFalsy();

    const moved = await api('DELETE', `/categories/${source.id}`, {
      mode: 'move',
      target_category_id: target.id,
    });
    expect(moved.status).toBe(204);
    expect(entry.category_id).toBe(target.id);
    expect(categories().some((c) => c.id === source.id)).toBe(false);
  });
});

describe('POST 与 PATCH /entries 长度', () => {
  it('title 100、question 500、content_md 20000 可写；超长带 resource=entry 且不落库', async () => {
    const id = space().id!;
    const before = mockKnowledge.state.entries.length;

    const missing = await api('POST', '/entries', { space_id: id });
    expectValidation(missing, { field: 'title', reason: 'required' });
    const blank = await api('POST', '/entries', { space_id: id, title: '  ' });
    expectValidation(blank, { field: 'title', reason: 'min_length_1' });

    const titleOver = await api('POST', '/entries', { space_id: id, title: '题'.repeat(101) });
    expectValidation(titleOver, {
      field: 'title',
      reason: 'max_length_100',
      resource: 'entry',
    });
    const questionOver = await api('POST', '/entries', {
      space_id: id,
      title: '短',
      question: '问'.repeat(501),
    });
    expectValidation(questionOver, {
      field: 'question',
      reason: 'max_length_500',
      resource: 'entry',
    });
    const contentOver = await api('POST', '/entries', {
      space_id: id,
      title: '短',
      content_md: '文'.repeat(20001),
    });
    expectValidation(contentOver, {
      field: 'content_md',
      reason: 'max_length_20000',
      resource: 'entry',
    });
    expect(mockKnowledge.state.entries).toHaveLength(before);

    const emojiTitle = '😀'.repeat(100);
    expect(emojiTitle.length).toBe(200);
    const created = await api('POST', '/entries', {
      space_id: id,
      title: `  ${'题'.repeat(100)}  `,
      question: '问'.repeat(500),
      content_md: '文'.repeat(20000),
    });
    expect(created.status).toBe(201);
    expect(created.json?.title).toBe('题'.repeat(100));
    expect(created.json?.question).toBe('问'.repeat(500));

    const emoji = await api('POST', '/entries', { space_id: id, title: emojiTitle });
    expect(emoji.status).toBe(201);
    expect(emoji.json?.title).toBe(emojiTitle);
    const emojiOver = await api('POST', '/entries', { space_id: id, title: `${emojiTitle}题` });
    expectValidation(emojiOver, {
      field: 'title',
      reason: 'max_length_100',
      resource: 'entry',
    });

    const entry = mockKnowledge.state.entries.find((e) => e.id === created.json?.id);
    if (!entry?.id) throw new Error('missing created entry');
    const version = entry.version;

    const patched = await api('PATCH', `/entries/${entry.id}`, {
      version,
      title: '  新标题  ',
      question: '问'.repeat(500),
      content_md: '文'.repeat(20000),
    });
    expect(patched.status).toBe(200);
    expect(patched.json?.title).toBe('新标题');
    expect(patched.json?.version).toBe(version! + 1);

    const staleTitle = entry.title;
    const tooLong = await api('PATCH', `/entries/${entry.id}`, {
      version: patched.json?.version,
      title: '题'.repeat(101),
    });
    expectValidation(tooLong, { field: 'title', reason: 'max_length_100', resource: 'entry' });
    const qLong = await api('PATCH', `/entries/${entry.id}`, {
      version: entry.version,
      question: '问'.repeat(501),
    });
    expectValidation(qLong, { field: 'question', reason: 'max_length_500', resource: 'entry' });
    const cLong = await api('PATCH', `/entries/${entry.id}`, {
      version: entry.version,
      content_md: '文'.repeat(20001),
    });
    expectValidation(cLong, {
      field: 'content_md',
      reason: 'max_length_20000',
      resource: 'entry',
    });
    expect(staleTitle).toBe('新标题');
    expect(entry.title).toBe('新标题');
    expect(entry.version).toBe(version! + 1);
    expect(entry.question).toBe('问'.repeat(500));
  });
});
