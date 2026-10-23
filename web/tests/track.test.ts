import { beforeEach, describe, expect, it } from 'vitest';
import { _queue, _setSender, flush, sanitize, track } from '@/lib/track';

describe('埋点封装', () => {
  let sent: { events: unknown[] }[] = [];
  beforeEach(() => {
    sent = [];
    _setSender(async (b) => {
      sent.push(b);
    });
    _queue().length = 0;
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
});
