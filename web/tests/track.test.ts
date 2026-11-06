import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { request } from '@/lib/api/client';
import { ApiError } from '@/lib/errors';
import { _eventPosts, injectEvents429 } from '@/mocks/handlers';
import {
  _resetTrack,
  _setSender,
  APP_VERSION,
  flush,
  sanitize,
  track,
  type TrackRequestBody,
} from '@/lib/track';

describe('埋点封装', () => {
  let sent: TrackRequestBody[] = [];
  beforeEach(() => {
    sent = [];
    _setSender(async (b) => {
      sent.push(b);
    });
    _resetTrack();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
  it('AC-09-13 只保留白名单键，丢弃正文类字段', () => {
    expect(
      sanitize('search', { mode: 'hybrid', result_count: 3, q: '用户检索词', latency_ms: 120 }),
    ).toEqual({ mode: 'hybrid', result_count: 3, latency_ms: 120 });
    expect(sanitize('question_expand', { category: 'sql', text: '题目全文' })).toEqual({
      category: 'sql',
    });
    expect(
      sanitize('question_expand', {
        category: 'technical',
        status: 'viewed',
        stem: '题干不得进埋点',
        text: '题目全文',
      }),
    ).toEqual({ category: 'technical', status: 'viewed' });
    expect(
      sanitize('question_mark', {
        category: 'technical',
        status: 'mastered',
        question: '题干不得进埋点',
      }),
    ).toEqual({ category: 'technical', status: 'mastered' });
  });
  it('长字符串（疑似正文）被丢弃', () => {
    expect(sanitize('page_view', { page: 'x'.repeat(200) })).toEqual({});
  });
  it('满 50 条自动批量上报，形状对齐 EventInput', async () => {
    for (let i = 0; i < 120; i++) track('question_mark', { status: 'viewed' });
    await flush();
    expect(sent.map((b) => b.events.length)).toEqual([50, 50, 20]);
    expect(Object.keys(sent[0].events[0] as object).sort()).toEqual([
      'client_ts',
      'name',
      'page',
      'props',
    ]);
  });
  it('上报请求体自动带 ctx.page / app_version / session_id', async () => {
    vi.stubGlobal('location', { pathname: '/job-cards' });
    const store = new Map<string, string>();
    vi.stubGlobal('sessionStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
    });
    track('question_mark', { status: 'viewed' });
    await flush();
    expect(sent).toHaveLength(1);
    expect(sent[0].ctx).toEqual({
      page: '/job-cards',
      app_version: APP_VERSION,
      session_id: expect.any(String),
    });
    expect(sent[0].ctx.session_id.length).toBeGreaterThan(0);
    expect(sent[0].ctx.app_version).toBe(APP_VERSION);
    expect(sent[0].events[0].props).not.toHaveProperty('session_id');
    expect(sent[0].events[0].props).not.toHaveProperty('app_version');
    const sid = sent[0].ctx.session_id;
    track('question_expand', { category: 'sql' });
    await flush();
    expect(sent[1].ctx.session_id).toBe(sid);
    expect(store.get('laoji_session_id')).toBe(sid);
  });
  it('ctx.page 最长 100，且不把正文塞进 ctx', async () => {
    vi.stubGlobal('location', { pathname: `/${'p'.repeat(180)}` });
    track('page_view', { page: 'x'.repeat(200) });
    await flush();
    expect(sent[0].ctx.page).toHaveLength(100);
    expect(sent[0].events[0].props).toEqual({});
  });
  it('429 按 retryAfter 退避，不重复上报，也不丢退避期间的新事件', async () => {
    vi.useFakeTimers();
    const bodies: TrackRequestBody[] = [];
    let calls = 0;
    _setSender(async (b) => {
      calls += 1;
      if (calls === 1) throw new ApiError(429, { code: 'RATE_LIMITED', message: 'limited' }, 2);
      bodies.push(b);
    });
    track('question_mark', { status: 'viewed' });
    const first = flush();
    const second = flush();
    await first;
    await second;
    expect(calls).toBe(1);
    expect(bodies).toHaveLength(0);
    track('question_expand', { category: 'sql' });
    await vi.advanceTimersByTimeAsync(1999);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(bodies).toHaveLength(2);
    const names = bodies.flatMap((b) => b.events.map((e) => e.name));
    expect(names).toEqual(['question_mark', 'question_expand']);
    expect(calls).toBe(3);
  });
  it('没有 Retry-After 时按 1 秒退避', async () => {
    vi.useFakeTimers();
    let calls = 0;
    _setSender(async () => {
      calls += 1;
      if (calls === 1) throw new ApiError(429, { code: 'RATE_LIMITED', message: 'limited' });
    });
    track('question_mark', { status: 'viewed' });
    await flush();
    await vi.advanceTimersByTimeAsync(999);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toBe(2);
  });
  it('MSW 429 注入带 Retry-After，同一批只再成功上报一次', async () => {
    injectEvents429(1, 1);
    _setSender((body) => request('post', '/events', { body }));
    track('question_mark', { status: 'viewed' });
    const started = Date.now();
    await flush();
    expect(_eventPosts().map((p) => p.status)).toEqual([429]);
    await vi.waitFor(
      () => {
        expect(_eventPosts().map((p) => p.status)).toEqual([429, 202]);
      },
      { timeout: 2500 },
    );
    expect(Date.now() - started).toBeGreaterThanOrEqual(900);
    const names = _eventPosts().map((p) => (p.body as TrackRequestBody).events.map((e) => e.name));
    expect(names).toEqual([['question_mark'], ['question_mark']]);
  });
});
