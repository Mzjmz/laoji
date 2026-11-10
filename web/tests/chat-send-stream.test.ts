/** sendStream 不替换 globalThis.fetch；非 JSON 502/503 在 toApiError 归一；停止 reason 传到 fetch。 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { server } from '@/mocks/node';
import { USER_STOP_REASON as LEGACY_STOP } from '@/api/client';
import { rawFetch, toApiError, USER_STOP_REASON } from '@/lib/api/client';
import { streamMessage } from '@/lib/api/stream';
import { sendStream } from '@/lib/chat/api';

const MSG = '*/api/v1/conversations/:conversationId/messages';
const down = (status: number) =>
  new HttpResponse('down', { status, headers: { 'Content-Type': 'text/plain' } });

function hold() {
  const gates = new Map<string, () => void>();
  const signals: AbortSignal[] = [];
  server.use(
    http.post(MSG, async ({ params, request }) => {
      signals.push(request.signal);
      await new Promise<void>((resolve) => {
        gates.set(String(params.conversationId), resolve);
        request.signal.addEventListener('abort', () => resolve(), { once: true });
      });
      return down(502);
    }),
  );
  return { gates, signals };
}

afterEach(() => server.resetHandlers());

describe('sendStream', () => {
  it('重叠的流不换 fetch，裸 502/503 带 bare_gateway，停止 reason 是 userStop', async () => {
    const original = globalThis.fetch;
    const held = hold();
    server.use(http.post('*/api/v1/other/messages-probe', () => new HttpResponse('raw', { status: 502 })));
    const errs: unknown[] = [];
    const a = sendStream('conv-a', { content: 'a' }, { onError: (e) => errs.push(e) });
    const b = sendStream('conv-b', { content: 'b' }, { onError: (e) => errs.push(e) });
    expect(globalThis.fetch).toBe(original);
    await vi.waitFor(() => expect(held.gates.size).toBe(2));
    expect(await (await rawFetch('post', '/other/messages-probe')).text()).toBe('raw');
    held.gates.get('conv-a')?.();
    held.gates.get('conv-b')?.();
    await Promise.all([a.done, b.done]);
    expect(globalThis.fetch).toBe(original);
    expect(errs).toEqual([
      { code: 'INTERNAL_ERROR', message: expect.any(String), details: { source: 'bare_gateway', status: 502 } },
      { code: 'INTERNAL_ERROR', message: expect.any(String), details: { source: 'bare_gateway', status: 502 } },
    ]);
    expect((await toApiError(down(503))).body.details).toMatchObject({ source: 'bare_gateway', status: 503 });
    expect(
      (await toApiError(new Response(JSON.stringify({ code: 'AI_UPSTREAM_ERROR', message: 'x' }), { status: 502 }))).body,
    ).toEqual({ code: 'AI_UPSTREAM_ERROR', message: 'x' });
    expect((await toApiError(new Response('boom', { status: 500 }))).body.details).toBeUndefined();
    expect(LEGACY_STOP).toBe('userStop');
    const stop = sendStream('conv-stop', { content: 's' }, {});
    await vi.waitFor(() => expect(held.signals.length).toBeGreaterThanOrEqual(3));
    stop.abort();
    await stop.done;
    expect(held.signals.at(-1)?.reason).toBe(USER_STOP_REASON);
    const outer = new AbortController();
    const direct = streamMessage('conv-direct', { content: 'd' }, { signal: outer.signal });
    await vi.waitFor(() => expect(held.signals).toHaveLength(4));
    outer.abort(USER_STOP_REASON);
    await direct.done;
    expect(held.signals[3]?.reason).toBe(USER_STOP_REASON);
  });
});
