import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  _queue,
  _resetSession,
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
    _queue().length = 0;
    _resetSession();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  it('AC-09-13 只保留白名单键，丢弃正文类字段', () => {
    expect(
      sanitize('search', { mode: 'hybrid', result_count: 3, q: '用户检索词', latency_ms: 120 }),
    ).toEqual({ mode: 'hybrid', result_count: 3, latency_ms: 120 });
    expect(sanitize('question_expand', { category: 'sql', text: '题目全文' })).toEqual({
      category: 'sql',
    });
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
});
