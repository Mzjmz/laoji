/** T58-03：POST /search 的 MSW 校验与服务端 parseSearch 的 {field, reason} 一致。 */
import { beforeEach, describe, expect, it } from 'vitest';
import { mockKnowledge } from '@/mocks/fe-b-knowledge';

type Hit = { entry?: { title?: string }; match_type?: string };
type Json = {
  code?: string;
  details?: Record<string, unknown>;
  items?: Hit[];
  total?: number;
  has_more?: boolean;
  mode_used?: string;
  degraded?: boolean;
};

const post = async (
  body?: unknown,
  init?: { headers?: Record<string, string>; raw?: string; search?: string },
) => {
  const raw = init?.raw;
  const hasBody = raw !== undefined || body !== undefined;
  const res = await fetch(`http://localhost/api/v1/search${init?.search ?? ''}`, {
    method: 'POST',
    headers: {
      ...(hasBody ? { 'content-type': 'application/json' } : {}),
      ...init?.headers,
    },
    body: raw !== undefined ? raw : body === undefined ? undefined : JSON.stringify(body),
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

const idAt = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

beforeEach(() => {
  mockKnowledge.reset();
});

const spaceId = () => {
  const id = mockKnowledge.state.spaces[0]?.id;
  if (!id) throw new Error('missing space');
  return id;
};
const categoryId = (index: number) => {
  const id = mockKnowledge.state.categories.filter((c) => c.space_id === spaceId())[index]?.id;
  if (!id) throw new Error('missing category');
  return id;
};

describe('POST /search 请求体', () => {
  it('空体、坏 JSON、非对象为 400，先失败的字段先返回', async () => {
    expectValidation(await post(), { field: 'body', reason: 'required' });
    expectValidation(await post(undefined, { raw: '   ' }), { field: 'body', reason: 'required' });
    expectValidation(await post(undefined, { raw: '{' }), {
      field: 'body',
      reason: 'invalid_json',
    });
    expectValidation(await post(null), { field: 'body', reason: 'must_be_object' });
    expectValidation(await post([]), { field: 'body', reason: 'must_be_object' });
    expectValidation(await post('星型'), { field: 'body', reason: 'must_be_object' });
    expectValidation(await post(1), { field: 'body', reason: 'must_be_object' });
    expectValidation(await post({ mode: 'nope', limit: 99 }), {
      field: 'query',
      reason: 'required',
    });
    expectValidation(await post({ query: '星型', mode: 'nope', limit: 99, space_ids: 'x' }), {
      field: 'mode',
      reason: 'invalid_enum',
    });
  });

  it('query 缺省、类型、空白和 200 个码点', async () => {
    expectValidation(await post({}), { field: 'query', reason: 'required' });
    expectValidation(await post({ query: null }), { field: 'query', reason: 'must_be_string' });
    expectValidation(await post({ query: 1 }), { field: 'query', reason: 'must_be_string' });
    expectValidation(await post({ query: '' }), { field: 'query', reason: 'min_length_1' });
    expectValidation(await post({ query: '   ' }), { field: 'query', reason: 'min_length_1' });

    const twoHundred = '测'.repeat(200);
    const max = await post({ query: twoHundred });
    expect(max.status).toBe(200);
    expect(max.json?.total).toBe(0);
    expectValidation(await post({ query: `${twoHundred}测` }), {
      field: 'query',
      reason: 'max_length_200',
    });

    const emoji = '😀'.repeat(200);
    expect([...emoji].length).toBe(200);
    expect(emoji.length).toBe(400);
    const emojiOk = await post({ query: emoji });
    expect(emojiOk.status).toBe(200);
    expectValidation(await post({ query: `${emoji}中` }), {
      field: 'query',
      reason: 'max_length_200',
    });
  });

  it('mode、sort、difficulty 只接受服务端枚举', async () => {
    expectValidation(await post({ query: '星型', mode: 'vector' }), {
      field: 'mode',
      reason: 'invalid_enum',
    });
    expectValidation(await post({ query: '星型', mode: null }), {
      field: 'mode',
      reason: 'invalid_enum',
    });
    expectValidation(await post({ query: '星型', sort: 'time' }), {
      field: 'sort',
      reason: 'invalid_enum',
    });
    expectValidation(await post({ query: '星型', difficulty: 'easy' }), {
      field: 'difficulty',
      reason: 'invalid_enum',
    });
    expectValidation(await post({ query: '星型', difficulty: null }), {
      field: 'difficulty',
      reason: 'invalid_enum',
    });
    const hybrid = await post({ query: '星型' });
    expect(hybrid.status).toBe(200);
    expect(hybrid.json?.mode_used).toBe('hybrid');
    expect(hybrid.json?.degraded).toBe(false);
    const keyword = await post({ query: '星型', mode: 'keyword' });
    expect(keyword.json).toMatchObject({ mode_used: 'keyword', degraded: false, total: 1 });
    const semantic = await post({ query: '星型', mode: 'semantic' });
    expect(semantic.json?.mode_used).toBe('semantic');
    expect(semantic.json?.total).toBe(1);
  });

  it('offset 与 limit 的整数范围，数字字符串按服务端口径', async () => {
    expectValidation(await post({ query: '星型', offset: -1 }), {
      field: 'offset',
      reason: 'min_0',
    });
    expectValidation(await post({ query: '星型', offset: '-1' }), {
      field: 'offset',
      reason: 'min_0',
    });
    expectValidation(await post({ query: '星型', offset: 1.5 }), {
      field: 'offset',
      reason: 'must_be_integer',
    });
    expectValidation(await post({ query: '星型', offset: '1.5' }), {
      field: 'offset',
      reason: 'must_be_integer',
    });
    expectValidation(await post({ query: '星型', limit: 0 }), { field: 'limit', reason: 'min_1' });
    expectValidation(await post({ query: '星型', limit: 21 }), {
      field: 'limit',
      reason: 'max_20',
    });
    expectValidation(await post({ query: '星型', limit: true }), {
      field: 'limit',
      reason: 'must_be_integer',
    });
    const limit = await post({ query: '星型', limit: '20', offset: '0' });
    expect(limit.status).toBe(200);
    expect(limit.json?.total).toBe(1);
    expect(limit.json?.items).toHaveLength(1);
  });

  it('space_ids 与 category_ids 必须是最多 50 个 uuid', async () => {
    for (const field of ['space_ids', 'category_ids'] as const) {
      expectValidation(await post({ query: '星型', [field]: 'x' }), {
        field,
        reason: 'must_be_array',
      });
      expectValidation(await post({ query: '星型', [field]: null }), {
        field,
        reason: 'must_be_array',
      });
      const tooMany = Array.from({ length: 51 }, (_, i) => idAt(300 + i));
      expectValidation(await post({ query: '星型', [field]: tooMany }), {
        field,
        reason: 'max_items_50',
      });
      expectValidation(await post({ query: '星型', [field]: [idAt(1), 'nope'] }), {
        field: `${field}[1]`,
        reason: 'must_be_uuid',
      });
    }
    const fifty = [spaceId(), ...Array.from({ length: 49 }, (_, i) => idAt(400 + i))];
    const ok = await post({ query: '星型', space_ids: fifty });
    expect(ok.status).toBe(200);
    expect(ok.json?.total).toBe(1);
  });

  it('tags 必须是最多 20 个、每项最多 32 码点的字符串', async () => {
    expectValidation(await post({ query: '星型', tags: '建模' }), {
      field: 'tags',
      reason: 'must_be_array',
    });
    expectValidation(await post({ query: '星型', tags: Array.from({ length: 21 }, () => 'a') }), {
      field: 'tags',
      reason: 'max_items_20',
    });
    expectValidation(await post({ query: '星型', tags: ['建模', 1] }), {
      field: 'tags[1]',
      reason: 'must_be_string',
    });
    const long = '签'.repeat(33);
    expect([...long].length).toBe(33);
    expectValidation(await post({ query: '星型', tags: [long] }), {
      field: 'tags[0]',
      reason: 'max_length_32',
    });
    const edge = await post({ query: '星型', tags: ['签'.repeat(32)] });
    expect(edge.status).toBe(200);
    expect(edge.json?.total).toBe(0);
    expectValidation(await post({ query: '星型', tags: 'x', difficulty: 'nope' }), {
      field: 'tags',
      reason: 'must_be_array',
    });
  });
});

describe('POST /search 合法检索', () => {
  it('hybrid、关键词、筛选、分页和 [mock:degraded] 仍按原口径', async () => {
    const created = await fetch('http://localhost/api/v1/entries', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        space_id: spaceId(),
        category_id: categoryId(1),
        title: '星型补充',
        content_md: '星型补充',
        tags: ['调度'],
        difficulty: 'senior',
      }),
    });
    expect(created.status).toBe(201);
    const seed = mockKnowledge.state.entries.find((e) => e.title?.includes('星型模型'));
    const extra = mockKnowledge.state.entries.find((e) => e.title === '星型补充');
    if (!seed || !extra) throw new Error('missing entries');
    seed.updated_at = '2020-01-01T00:00:00.000Z';
    extra.updated_at = '2020-06-01T00:00:00.000Z';

    const trimmed = await post({ query: '  星型  ' });
    expect(trimmed.status).toBe(200);
    expect(trimmed.json?.total).toBe(2);
    expect(trimmed.json?.items?.[0]?.entry?.title).toContain('星型模型');
    expect(trimmed.json?.items?.[0]?.entry && JSON.stringify(trimmed.json.items[0])).toContain(
      '<mark>星型</mark>',
    );

    const bySpace = await post({ query: '星型', space_ids: [spaceId()] });
    expect(bySpace.json?.total).toBe(2);
    const otherSpace = await post({ query: '星型', space_ids: [idAt(90)] });
    expect(otherSpace.json?.total).toBe(0);
    const emptySpace = await post({ query: '星型', space_ids: [] });
    expect(emptySpace.json?.total).toBe(2);

    const bySeedCat = await post({ query: '星型', category_ids: [categoryId(0)] });
    expect(bySeedCat.json?.items?.map((item) => item.entry?.title)).toEqual([seed.title]);
    const byExtraCat = await post({ query: '星型', category_ids: [categoryId(1)] });
    expect(byExtraCat.json?.items?.[0]?.entry?.title).toBe('星型补充');

    expect((await post({ query: '星型', tags: ['建模'] })).json?.total).toBe(1);
    expect((await post({ query: '星型', tags: ['调度'] })).json?.items?.[0]?.entry?.title).toBe(
      '星型补充',
    );
    expect((await post({ query: '星型', tags: ['建模', '调度'] })).json?.total).toBe(0);

    expect((await post({ query: '星型', difficulty: 'mid' })).json?.total).toBe(1);
    expect(
      (await post({ query: '星型', difficulty: 'senior' })).json?.items?.[0]?.entry?.title,
    ).toBe('星型补充');
    expect((await post({ query: '星型', difficulty: 'junior' })).json?.total).toBe(0);

    const relevance = await post({ query: '星型', sort: 'relevance' });
    expect(relevance.json?.items?.[0]?.entry?.title).toBe(seed.title);
    const updated = await post({ query: '星型', sort: 'updated' });
    expect(updated.json?.items?.[0]?.entry?.title).toBe('星型补充');

    const page = await post({ query: '星型', offset: 1, limit: 1 });
    expect(page.json).toMatchObject({ total: 2, has_more: false });
    expect(page.json?.items?.[0]?.entry?.title).toBe('星型补充');
    const first = await post({ query: '星型', offset: 0, limit: 1 });
    expect(first.json?.has_more).toBe(true);
    expect(first.json?.items?.[0]?.entry?.title).toBe(seed.title);

    const marker = await post({ query: '星型[mock:degraded]' });
    expect(marker.json).toMatchObject({ degraded: true, mode_used: 'keyword', total: 2 });
    const keywordMarker = await post({ query: '星型[mock:degraded]', mode: 'keyword' });
    expect(keywordMarker.json).toMatchObject({ degraded: false, mode_used: 'keyword', total: 2 });
  });

  it('embed_gate 仍跳过 pending；search_degraded 仍交给通用桩', async () => {
    const pending = await post(
      { query: '星型', mode: 'semantic' },
      { headers: { 'x-mock-scenario': 'embed_gate' } },
    );
    expect(pending.status).toBe(200);
    expect(pending.json).toMatchObject({ total: 0, mode_used: 'semantic' });
    const keyword = await post(
      { query: '星型', mode: 'keyword' },
      { headers: { 'x-mock-scenario': 'embed_gate' } },
    );
    expect(keyword.json).toMatchObject({ total: 1, mode_used: 'keyword' });
    expect(keyword.json?.items?.[0]?.match_type).toBe('keyword');
    expectValidation(await post({ query: 1 }, { headers: { 'x-mock-scenario': 'embed_gate' } }), {
      field: 'query',
      reason: 'must_be_string',
    });

    const query = await post({ q: 'x' }, { search: '?mock=search_degraded' });
    expect(query.status).toBe(200);
    expect(query.json?.degraded).toBe(true);
    expect(query.json?.code).toBeUndefined();
    const header = await post({ q: 'x' }, { headers: { 'x-mock-scenario': 'search_degraded' } });
    expect(header.status).toBe(200);
    expect(header.json?.degraded).toBe(true);
    expect(header.json?.code).toBeUndefined();
  });
});
