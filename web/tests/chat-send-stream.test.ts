/** PR-3 r2：sendStream 不替换 globalThis.fetch；非 JSON 502/503 在 toApiError 归一；停止的 reason 传到 fetch。 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { server } from '@/mocks/node';
import { USER_STOP_REASON as LEGACY_STOP } from '@/api/client';
import { rawFetch, toApiError, USER_STOP_REASON } from '@/lib/api/client';
import { streamMessage } from '@/lib/api/stream';
import { sendStream } from '@/lib/chat/api';

const MSG = '*/api/v1/conversations/:conversationId/messages';
const text502 = () => new HttpResponse('down', { status: 502, headers: { 'Content-Type': 'text/plain' } });

/** 每个会话的 POST 都挂住，直到测试放行或请求被 abort。 */
function holdStreams() {
  const gates = new Map<string, () => void>();
  const signals: AbortSignal[] = [];
  server.use(
    http.post(MSG, async ({ params, request }) => {
      signals.push(request.signal);
      await new Promise<void>((resolve) => {
        gates.set(String(params.conversationId), resolve);
        request.signal.addEventListener('abort', () => resolve(), { once: true });
      });
      return text502();
    }),
  );
  return { gates, signals };
}

afterEach(() => server.resetHandlers());

describe('sendStream 不碰全局 fetch', () => {
  it('两个流重叠时 globalThis.fetch 始终不变，并发的其他请求拿到原始响应', async () => {
    const original = globalThis.fetch;
    const { gates } = holdStreams();
    server.use(http.post('*/api/v1/other/messages-probe', () => new HttpResponse('raw', { status: 502 })));
    const errs: unknown[] = [];
    const a = sendStream('conv-a', { content: 'a' }, { onError: (e) => errs.push(e) });
    expect(globalThis.fetch).toBe(original);
    const b = sendStream('conv-b', { content: 'b' }, { onError: (e) => errs.push(e) });
    expect(globalThis.fetch).toBe(original);
    await vi.waitFor(() => expect(gates.size).toBe(2));
    const probe = await rawFetch('post', '/other/messages-probe');
    expect(probe.status).toBe(502);
    expect(await probe.text()).toBe('raw');
    gates.get('conv-a')?.();
    await a.done;
    expect(globalThis.fetch).toBe(original);
    gates.get('conv-b')?.();
    await b.done;
    expect(globalThis.fetch).toBe(original);
    expect(errs).toEqual([
      { code: 'INTERNAL_ERROR', message: expect.any(String), details: { source: 'bare_gateway', status: 502 } },
      { code: 'INTERNAL_ERROR', message: expect.any(String), details: { source: 'bare_gateway', status: 502 } },
    ]);
  });

  it('toApiError：非 JSON 的 502/503 补 bare_gateway，JSON 错误和其它状态原样', async () => {
    const bare = await toApiError(new Response('down', { status: 503 }));
    expect(bare.body).toMatchObject({ code: 'INTERNAL_ERROR', details: { source: 'bare_gateway', status: 503 } });
    const json = await toApiError(
      new Response(JSON.stringify({ code: 'AI_UPSTREAM_ERROR', message: 'x' }), { status: 502 }),
    );
    expect(json.body).toEqual({ code: 'AI_UPSTREAM_ERROR', message: 'x' });
    const other = await toApiError(new Response('boom', { status: 500 }));
    expect(other.body.details).toBeUndefined();
  });

  it('停止：reason=userStop 一路传到 fetch 的 signal，旧路径仍可导入', async () => {
    expect(USER_STOP_REASON).toBe('userStop');
    expect(LEGACY_STOP).toBe(USER_STOP_REASON);
    const { signals } = holdStreams();
    const run = sendStream('conv-stop', { content: 's' }, {});
    await vi.waitFor(() => expect(signals).toHaveLength(1));
    run.abort();
    await run.done;
    expect(signals[0]?.aborted).toBe(true);
    expect(signals[0]?.reason).toBe(USER_STOP_REASON);
    const outer = new AbortController();
    const direct = streamMessage('conv-direct', { content: 'd' }, { signal: outer.signal });
    await vi.waitFor(() => expect(signals).toHaveLength(2));
    outer.abort(USER_STOP_REASON);
    await direct.done;
    expect(signals[1]?.reason).toBe(USER_STOP_REASON);
  });
});