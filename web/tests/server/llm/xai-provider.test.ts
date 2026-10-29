import { describe, expect, it } from 'vitest';
import { XaiProvider } from '../../../src/server/llm/providers/xai.js';
import {
  UpstreamError,
  type ProviderRequest,
  type StreamChunk,
  type Usage,
} from '../../../src/server/llm/types.js';

const KEY = 'sk-xai-T36-01-secret';
const BASE = 'https://example.invalid/v1';
const ZERO: Usage = { tokens_in: 0, tokens_cached: 0, tokens_out: 0 };
const enc = new TextEncoder();

function provider(fetchImpl: typeof fetch) {
  return new XaiProvider(KEY, BASE, fetchImpl);
}
function ask(over: Partial<ProviderRequest> = {}): ProviderRequest {
  return {
    model: 'grok-4.3',
    reasoning: 'low',
    messages: [{ role: 'user', content: 'hello' }],
    max_tokens: 16,
    scene: 'qa',
    signal: new AbortController().signal,
    ...over,
  };
}
function noKey(e: unknown) {
  const text = e instanceof Error ? `${e.name}\n${e.message}\n${e.stack ?? ''}` : String(e);
  expect(text).not.toContain(KEY);
}
function expectErr(
  e: unknown,
  kind: UpstreamError['kind'],
  message: string,
  retryAfterMs?: number,
) {
  expect(e).toBeInstanceOf(UpstreamError);
  const err = e as UpstreamError;
  expect(err.kind).toBe(kind);
  expect(err.message).toBe(message);
  expect(err.retryAfterMs).toBe(retryAfterMs);
  noKey(err);
}
function chatErr(fetchImpl: typeof fetch, over: Partial<ProviderRequest> = {}) {
  return provider(fetchImpl)
    .chat(ask(over))
    .catch((caught: unknown) => caught);
}
function jsonFetch(
  status: number,
  body: unknown,
  headers?: Record<string, string>,
  seen?: { url: string; auth: string },
): typeof fetch {
  return async (input, init) => {
    if (seen) {
      seen.url = String(input);
      seen.auth = new Headers(init?.headers).get('authorization') ?? '';
    }
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json', ...headers },
    });
  };
}
function sse(payload: unknown): string {
  return `data: ${JSON.stringify(payload)}\n`;
}
function delta(text: string, usage?: Record<string, unknown>): string {
  return sse({
    choices: [{ delta: { content: text } }],
    ...(usage ? { usage } : {}),
  });
}
function tokens(tokensIn: number, tokensOut: number, cached = 0) {
  return {
    prompt_tokens: tokensIn,
    completion_tokens: tokensOut,
    prompt_tokens_details: { cached_tokens: cached },
  };
}
function scriptedFetch(
  parts: ReadonlyArray<string | Error>,
  opts: { reads?: { n: number }; beforeRead?: (index: number) => void } = {},
): typeof fetch {
  const encoded: Array<Uint8Array | Error> = parts.map((part) =>
    typeof part === 'string' ? enc.encode(part) : part,
  );
  return async () => {
    let i = 0;
    const body = {
      getReader() {
        return {
          async read(): Promise<ReadableStreamReadResult<Uint8Array>> {
            if (opts.reads) opts.reads.n += 1;
            opts.beforeRead?.(i);
            if (i >= encoded.length) return { done: true, value: undefined };
            const part = encoded[i];
            i += 1;
            if (part instanceof Error) throw part;
            if (!part) return { done: true, value: undefined };
            return { done: false, value: part };
          },
        };
      },
    };
    return { status: 200, ok: true, headers: new Headers(), body } as unknown as Response;
  };
}
async function take(gen: AsyncIterable<StreamChunk>): Promise<StreamChunk[]> {
  const chunks: StreamChunk[] = [];
  for await (const chunk of gen) chunks.push(chunk);
  return chunks;
}
async function takeErr(gen: AsyncIterable<StreamChunk>) {
  const chunks: StreamChunk[] = [];
  try {
    for await (const chunk of gen) chunks.push(chunk);
    return { chunks, error: undefined as unknown };
  } catch (error) {
    return { chunks, error };
  }
}

describe('XaiProvider chat / stream（假 fetch，不出网）', () => {
  it('429 且 retry-after=3 时 kind 为 429、retryAfterMs 为 3000', async () => {
    const seen = { url: '', auth: '' };
    const e = await chatErr(jsonFetch(429, { error: KEY }, { 'retry-after': '3' }, seen));
    expect(seen.url).toBe(`${BASE}/chat/completions`);
    expect(seen.auth).toBe(`Bearer ${KEY}`);
    expectErr(e, '429', 'rate limited', 3000);
  });

  it('retry-after 缺失、0 或非数字时没有 retryAfterMs', async () => {
    const cases: Array<Record<string, string> | undefined> = [
      undefined,
      { 'retry-after': '0' },
      { 'retry-after': 'abc' },
    ];
    for (const headers of cases) {
      const e = await chatErr(jsonFetch(429, { error: KEY }, headers));
      expectErr(e, '429', 'rate limited');
    }
  });

  it('500 归为 5xx', async () => {
    const e = await chatErr(jsonFetch(500, { error: KEY }));
    expectErr(e, '5xx', 'upstream 500');
  });

  it('400 归为 4xx', async () => {
    const e = await chatErr(jsonFetch(400, { error: KEY }));
    expectErr(e, '4xx', 'upstream 400');
  });

  it('fetch 抛错归为 network', async () => {
    const fetchImpl: typeof fetch = async () => {
      throw new Error(`dial failed ${KEY}`);
    };
    expectErr(await chatErr(fetchImpl), 'network', 'network error');
  });

  it('signal 已 abort 归为 timeout', async () => {
    const ac = new AbortController();
    ac.abort();
    const fetchImpl: typeof fetch = async (_url, init) => {
      expect(init?.signal?.aborted).toBe(true);
      throw new DOMException(`aborted ${KEY}`, 'AbortError');
    };
    expectErr(await chatErr(fetchImpl, { signal: ac.signal }), 'timeout', 'upstream timeout');
  });

  it('chat 没有 content 归为 malformed', async () => {
    const fetchImpl = jsonFetch(200, {
      choices: [{ message: { content: null } }],
      leak: KEY,
    });
    expectErr(await chatErr(fetchImpl), 'malformed', 'no content');
  });

  it('data 行拆在两个 chunk 里仍输出 delta', async () => {
    const fetchImpl = scriptedFetch([
      'data: {"choices":[{"delta":{"content":"hel',
      'lo"}}]}\ndata: [DONE]\n',
    ]);
    expect(await take(provider(fetchImpl).stream(ask()))).toEqual([
      { type: 'delta', text: 'hello' },
      { type: 'done', usage: ZERO },
    ]);
  });

  it('非 data 行与坏 JSON 被跳过', async () => {
    const raw = [
      `: ${KEY}`,
      'event: ping',
      '',
      'data: {not-json',
      'data: {"choices":[{"delta":{"content":"ok"}}]}',
      'data: [DONE]',
    ].join('\n');
    const chunks = await take(provider(scriptedFetch([`${raw}\n`])).stream(ask()));
    expect(chunks).toEqual([
      { type: 'delta', text: 'ok' },
      { type: 'done', usage: ZERO },
    ]);
    expect(JSON.stringify(chunks)).not.toContain(KEY);
  });

  it('usage 以最后一次为准', async () => {
    const fetchImpl = scriptedFetch([
      delta('a', tokens(1, 1, 1)),
      sse({ usage: tokens(4, 2, 3) }),
      delta('b', tokens(9, 8, 7)),
      'data: [DONE]\n',
    ]);
    expect(await take(provider(fetchImpl).stream(ask()))).toEqual([
      { type: 'delta', text: 'a' },
      { type: 'delta', text: 'b' },
      { type: 'done', usage: { tokens_in: 9, tokens_cached: 7, tokens_out: 8 } },
    ]);
  });

  it('[DONE] 之后不再读', async () => {
    const reads = { n: 0 };
    const fetchImpl = scriptedFetch(
      [
        delta('hi'),
        'data: [DONE]\ndata: {"choices":[{"delta":{"content":"after"}}]}\n',
        new Error(`should not be read ${KEY}`),
      ],
      { reads },
    );
    expect(await take(provider(fetchImpl).stream(ask()))).toEqual([
      { type: 'delta', text: 'hi' },
      { type: 'done', usage: ZERO },
    ]);
    expect(reads.n).toBe(2);
  });

  it('流结束但没有 [DONE] 时补一个 done', async () => {
    const fetchImpl = scriptedFetch([delta('z', tokens(2, 1))]);
    expect(await take(provider(fetchImpl).stream(ask()))).toEqual([
      { type: 'delta', text: 'z' },
      { type: 'done', usage: { tokens_in: 2, tokens_cached: 0, tokens_out: 1 } },
    ]);
  });

  it('body 为空归为 malformed', async () => {
    const fetchImpl: typeof fetch = async () =>
      ({ status: 200, ok: true, headers: new Headers(), body: null }) as unknown as Response;
    const { chunks, error } = await takeErr(provider(fetchImpl).stream(ask()));
    expect(chunks).toEqual([]);
    expectErr(error, 'malformed', 'no body');
  });

  it('读流中途抛错归为 network', async () => {
    const fetchImpl = scriptedFetch([delta('a'), new Error(`reset ${KEY}`)]);
    const { chunks, error } = await takeErr(provider(fetchImpl).stream(ask()));
    expect(chunks).toEqual([{ type: 'delta', text: 'a' }]);
    expectErr(error, 'network', 'stream error');
  });

  it('读流中途 abort 归为 timeout', async () => {
    const ac = new AbortController();
    const fetchImpl = scriptedFetch([delta('a'), new Error(`reset ${KEY}`)], {
      beforeRead: (index) => {
        if (index === 1) ac.abort();
      },
    });
    const { chunks, error } = await takeErr(provider(fetchImpl).stream(ask({ signal: ac.signal })));
    expect(chunks).toEqual([{ type: 'delta', text: 'a' }]);
    expectErr(error, 'timeout', 'upstream timeout');
  });
});
