/**
 * T60-03：POST /events 的 MSW 与 readJson + trackEvents（events.ts:26-49）对齐。
 * 状态码与 details 同 svc-events.test.ts、routes-me.test.ts 的 ctx 用例。
 * 结构合法即 202。不改 track()，不改组件。
 */
import { describe, expect, it } from 'vitest';
import { _eventPosts, injectEvents429 } from '@/mocks/handlers';

type Details = { field: string; reason: string };

async function post(body?: unknown, raw?: string) {
  const payload = raw !== undefined ? raw : JSON.stringify(body);
  const res = await fetch('http://localhost/api/v1/events', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: payload,
  });
  const text = await res.text();
  const json = (text ? JSON.parse(text) : null) as {
    code?: string;
    details?: Details;
  } | null;
  return { status: res.status, retryAfter: res.headers.get('retry-after'), json, text };
}

function expectValidation(res: Awaited<ReturnType<typeof post>>, details: Details) {
  expect(res.status).toBe(400);
  expect(res.json?.code).toBe('VALIDATION_ERROR');
  expect(res.json?.details).toEqual(details);
  expect(_eventPosts().at(-1)?.status).toBe(400);
}

const pageView = {
  name: 'page_view',
  props: { page: '/kb' },
  client_ts: '2026-10-28T01:00:00+08:00',
};
const ctx = { page: '/kb', app_version: '0.1.0', session_id: 'sess-1' };

describe('POST /events 校验与 trackEvents 对齐', () => {
  it('合法 page_view 返回 202，白名单外的名称仍接受', async () => {
    const one = await post({ events: [pageView] });
    expect(one.status).toBe(202);
    expect(one.text).toBe('');
    expect(_eventPosts()).toEqual([{ status: 202, body: { events: [pageView] } }]);

    const withCtx = await post({
      anon_id: 'anon-1',
      ctx,
      events: [pageView, { name: 'unknown_evt' }, { name: 'entry_create' }],
    });
    expect(withCtx.status).toBe(202);
    expect(withCtx.text).toBe('');

    const fifty = await post({ events: Array.from({ length: 50 }, () => ({ name: 'page_view' })) });
    expect(fifty.status).toBe(202);
  });

  it('空正文、非法 JSON、非对象 body 返回 400', async () => {
    expectValidation(await post(undefined, ''), { field: 'body', reason: 'required' });
    expectValidation(await post(undefined, '   '), { field: 'body', reason: 'required' });
    expectValidation(await post(undefined, '{'), { field: 'body', reason: 'invalid_json' });
    for (const body of [null, [], 'x', 1, true]) {
      expectValidation(await post(body), { field: 'body', reason: 'must_be_object' });
    }
  });

  it('0 条 / 超 50 条 / 名称非法 / props 超 4KB / client_ts 非法 → 400', async () => {
    expectValidation(await post({ events: [] }), { field: 'events', reason: 'min_items_1' });
    expectValidation(await post({}), { field: 'events', reason: 'min_items_1' });
    expectValidation(await post({ events: 'page_view' }), {
      field: 'events',
      reason: 'min_items_1',
    });
    expectValidation(await post({ events: Array(51).fill({ name: 'page_view' }) }), {
      field: 'events',
      reason: 'max_items_50',
    });
    expectValidation(await post({ events: [{ name: 'Bad-Name' }] }), {
      field: 'events[0].name',
      reason: 'pattern',
    });
    expectValidation(await post({ events: [{ name: 'a' }, { name: 'page_view' }] }), {
      field: 'events[0].name',
      reason: 'pattern',
    });
    expectValidation(await post({ events: [pageView, { name: 'Bad-Name' }] }), {
      field: 'events[1].name',
      reason: 'pattern',
    });
    expectValidation(await post({ events: [null] }), {
      field: 'events[0]',
      reason: 'must_be_object',
    });
    expectValidation(
      await post({ events: [{ name: 'page_view', props: { page: 'x'.repeat(5000) } }] }),
      { field: 'events[0].props', reason: 'max_bytes_4096' },
    );
    expectValidation(await post({ events: [{ name: 'page_view', props: [] }] }), {
      field: 'events[0].props',
      reason: 'must_be_object',
    });
    expectValidation(await post({ events: [{ name: 'page_view', client_ts: 'nope' }] }), {
      field: 'events[0].client_ts',
      reason: 'date_time',
    });
    expectValidation(await post({ events: [{ name: 'page_view', client_ts: 1 }] }), {
      field: 'events[0].client_ts',
      reason: 'date_time',
    });
  });

  it('props 正好 4096 字节可以上报，多 1 字节 400', async () => {
    const fit = { page: 'x'.repeat(4085) };
    expect(new TextEncoder().encode(JSON.stringify(fit)).length).toBe(4096);
    const ok = await post({ events: [{ name: 'page_view', props: fit }] });
    expect(ok.status).toBe(202);
    const over = { page: 'x'.repeat(4086) };
    expect(new TextEncoder().encode(JSON.stringify(over)).length).toBe(4097);
    expectValidation(await post({ events: [{ name: 'page_view', props: over }] }), {
      field: 'events[0].props',
      reason: 'max_bytes_4096',
    });
  });

  it('ctx 缺键、未知字段、非对象返回 400；三键齐全可以上报', async () => {
    const events = { events: [pageView] };
    expectValidation(await post({ ctx: { ...ctx, extra: 1 }, ...events }), {
      field: 'ctx.extra',
      reason: 'unknown_field',
    });
    expectValidation(await post({ ctx: { page: '/', app_version: '1' }, ...events }), {
      field: 'ctx.session_id',
      reason: 'must_be_string',
    });
    expectValidation(await post({ ctx: { app_version: '1', session_id: 's' }, ...events }), {
      field: 'ctx.page',
      reason: 'must_be_string',
    });
    expectValidation(await post({ ctx: { page: '/', session_id: 's' }, ...events }), {
      field: 'ctx.app_version',
      reason: 'must_be_string',
    });
    expectValidation(await post({ ctx: { ...ctx, page: 1 }, ...events }), {
      field: 'ctx.page',
      reason: 'must_be_string',
    });
    expectValidation(await post({ ctx: 'x', ...events }), {
      field: 'ctx',
      reason: 'must_be_object',
    });
    expectValidation(await post({ ctx: { extra: 1 }, events: [] }), {
      field: 'ctx.extra',
      reason: 'unknown_field',
    });
    const ok = await post({ ctx: { page: '', app_version: '', session_id: '' }, ...events });
    expect(ok.status).toBe(202);
  });

  it('anon_id 与 page 超长返回 400，上限内可以上报', async () => {
    expectValidation(await post({ anon_id: 'a'.repeat(65), events: [pageView] }), {
      field: 'anon_id',
      reason: 'max_length_64',
    });
    expectValidation(await post({ anon_id: 1, ctx: { extra: 1 }, events: [] }), {
      field: 'anon_id',
      reason: 'must_be_string',
    });
    const anon = await post({ anon_id: 'a'.repeat(64), events: [pageView] });
    expect(anon.status).toBe(202);

    expectValidation(await post({ events: [{ name: 'page_view', page: 'p'.repeat(101) }] }), {
      field: 'events[0].page',
      reason: 'max_length_100',
    });
    const emoji = '😀'.repeat(100);
    expect([...emoji].length).toBe(100);
    expect(emoji.length).toBe(200);
    const page = await post({ events: [{ name: 'page_view', page: emoji }] });
    expect(page.status).toBe(202);
    expectValidation(await post({ events: [{ name: 'page_view', page: `${emoji}加` }] }), {
      field: 'events[0].page',
      reason: 'max_length_100',
    });
  });

  it('injectEvents429 仍先回 429，用完次数后合法 202、非法 400', async () => {
    injectEvents429(1, 4);
    const limited = await post(undefined, '{');
    expect(limited.status).toBe(429);
    expect(limited.json?.code).toBe('RATE_LIMITED');
    expect(limited.retryAfter).toBe('4');
    expect(_eventPosts().map((row) => row.status)).toEqual([429]);

    const bad = await post({ events: [] });
    expectValidation(bad, { field: 'events', reason: 'min_items_1' });

    injectEvents429(1, 4);
    const first = await post({ events: [{ name: 'page_view' }] });
    expect(first.status).toBe(429);
    expect(first.retryAfter).toBe('4');
    const second = await post({ events: [{ name: 'page_view' }] });
    expect(second.status).toBe(202);
    expect(
      _eventPosts()
        .map((row) => row.status)
        .slice(-2),
    ).toEqual([429, 202]);
  });
});
