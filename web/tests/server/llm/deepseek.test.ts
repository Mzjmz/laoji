import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { server } from '@/mocks/node';
import {
  DEEPSEEK_DEFAULT_BASE_URL,
  DEEPSEEK_DEFAULT_MODEL_STANDARD,
  DEEPSEEK_DEFAULT_MODEL_STRONG,
  DeepSeekProvider,
  type DeepSeekOptions,
} from '../../../src/server/llm/providers/deepseek.js';
import { UpstreamError, type ProviderRequest } from '../../../src/server/llm/types.js';

const KEY = 'sk-ds-Q3203-secret';
const CHAT = `${DEEPSEEK_DEFAULT_BASE_URL}/chat/completions`;
const HINT = 'Respond with a JSON object matching this schema:';

function provider(opts: DeepSeekOptions = {}) {
  return new DeepSeekProvider(KEY, { env: {}, ...opts });
}
function req(over: Partial<ProviderRequest> = {}): ProviderRequest {
  return {
    model: 'grok-4.3',
    reasoning: 'high',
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
function reply(content: string, usage: Record<string, unknown> = {}) {
  return HttpResponse.json({ choices: [{ message: { content } }], usage });
}
function usePost(url: string, respond: () => Response | Promise<Response>) {
  const seen = { auth: '', body: {} as Record<string, unknown> };
  server.use(
    http.post(url, async ({ request }) => {
      seen.auth = request.headers.get('authorization') ?? '';
      seen.body = (await request.json()) as Record<string, unknown>;
      return respond();
    }),
  );
  return seen;
}

describe('DeepSeekProvider MSW', () => {
  it('chat 成功：标准档，不发 reasoning_effort', async () => {
    const seen = usePost(CHAT, () =>
      reply('pong', {
        prompt_tokens: 11,
        completion_tokens: 4,
        prompt_tokens_details: { cached_tokens: 5 },
        prompt_cache_hit_tokens: 9,
      }),
    );
    const res = await provider().chat(req());
    expect(seen.auth).toBe(`Bearer ${KEY}`);
    expect(seen.body).toMatchObject({
      model: DEEPSEEK_DEFAULT_MODEL_STANDARD,
      max_tokens: 16,
      stream: false,
      messages: [{ role: 'user', content: 'hello' }],
    });
    expect(seen.body.reasoning_effort ?? seen.body.response_format).toBeUndefined();
    expect(res).toEqual({
      content: 'pong',
      usage: { tokens_in: 11, tokens_cached: 5, tokens_out: 4 },
    });
  });
  it('stream 分片、忽略 reasoning_content，强档带 usage', async () => {
    const enc = new TextEncoder();
    const parts = [
      'data: {"choices":[{"delta":{"reasoning_content":"think"}}]}\n',
      'data: {"choices":[{"delta":{"content":"hel',
      'lo"}}]}\n\n',
      'data: {"choices":[],"usage":{"prompt_tokens":4,"completion_tokens":2,"prompt_cache_hit_tokens":2}}\n\n',
      'data: [DONE]\n\n',
    ];
    const seen = usePost(CHAT, () => {
      const stream = new ReadableStream({
        start(controller) {
          for (const part of parts) controller.enqueue(enc.encode(part));
          controller.close();
        },
      });
      return new HttpResponse(stream, { headers: { 'content-type': 'text/event-stream' } });
    });
    const chunks = [];
    for await (const c of provider().stream(req({ model: 'grok-4.7' }))) chunks.push(c);
    expect(seen.body).toMatchObject({
      model: DEEPSEEK_DEFAULT_MODEL_STRONG,
      stream: true,
      stream_options: { include_usage: true },
    });
    expect(seen.body).not.toHaveProperty('reasoning_effort');
    expect(chunks).toEqual([
      { type: 'delta', text: 'hello' },
      { type: 'done', usage: { tokens_in: 4, tokens_cached: 2, tokens_out: 2 } },
    ]);
  });
  it('json_schema 降级为 json_object，schema 附在 system 末尾', async () => {
    const schema = { name: 'demo', schema: { type: 'object' } };
    const hint = `${HINT}\n${JSON.stringify(schema)}`;
    const messages = [
      { role: 'system' as const, content: 'Classify.' },
      { role: 'user' as const, content: 'ping' },
    ];
    const before = messages.map((m) => ({ ...m }));
    const seen = usePost(CHAT, () => reply('{"ok":true}'));
    const p = provider();
    await p.chat(req({ json_schema: schema, messages }));
    expect(messages).toEqual(before);
    expect(seen.body.response_format).toEqual({ type: 'json_object' });
    expect(seen.body).not.toHaveProperty('json_schema');
    expect(seen.body).not.toHaveProperty('reasoning_effort');
    expect(seen.body.messages).toEqual([
      { role: 'system', content: `Classify.\n\n${hint}` },
      { role: 'user', content: 'ping' },
    ]);
    await p.chat(req({ json_schema: schema, messages: [{ role: 'user', content: 'only' }] }));
    expect(seen.body.messages).toEqual([
      { role: 'system', content: hint },
      { role: 'user', content: 'only' },
    ]);
  });
  it('embed 抛 embedding_not_supported，且不打上游', async () => {
    let hit = 0;
    server.use(
      http.all(`${DEEPSEEK_DEFAULT_BASE_URL}/*`, () => {
        hit += 1;
        return HttpResponse.json({ error: KEY });
      }),
    );
    const e = await provider()
      .embed({
        model: 'xai:v1@1024',
        texts: ['a'],
        dimensions: 1024,
        signal: new AbortController().signal,
        scene: 'embedding',
      })
      .catch((x: unknown) => x);
    expect(e).toBeInstanceOf(UpstreamError);
    expect(e).toMatchObject({ kind: '4xx', message: 'embedding_not_supported' });
    expect(hit).toBe(0);
    noKey(e);
  });
  it('401 归为 4xx，响应体里的密钥不进错误', async () => {
    const seen = usePost(CHAT, () => HttpResponse.json({ error: KEY }, { status: 401 }));
    const e = await provider()
      .chat(req())
      .catch((x: unknown) => x);
    expect(seen.auth).toBe(`Bearer ${KEY}`);
    expect(e).toMatchObject({ kind: '4xx', message: 'upstream 401' });
    noKey(e);
  });
  it('429 读取 retry-after，错误不含密钥', async () => {
    usePost(CHAT, () =>
      HttpResponse.json({ error: KEY }, { status: 429, headers: { 'retry-after': '2' } }),
    );
    const e = await provider()
      .chat(req())
      .catch((x: unknown) => x);
    expect(e).toMatchObject({ kind: '429', message: 'rate limited', retryAfterMs: 2000 });
    noKey(e);
  });
  it('abort 归为 timeout，错误不含密钥', async () => {
    server.use(
      http.post(CHAT, ({ request }) => {
        return new Promise((_resolve, reject) => {
          const abort = () => reject(new DOMException('aborted', 'AbortError'));
          if (request.signal.aborted) abort();
          else request.signal.addEventListener('abort', abort, { once: true });
        });
      }),
    );
    const ac = new AbortController();
    const pending = provider().chat(req({ signal: ac.signal }));
    ac.abort();
    const e = await pending.catch((x: unknown) => x);
    expect(e).toMatchObject({ kind: 'timeout', message: 'upstream timeout' });
    noKey(e);
  });
  it('空白档位回默认，BASE_URL 去掉末尾斜杠', async () => {
    const url = 'https://ds.example/chat/completions';
    const seen = usePost(url, () => reply('ok'));
    const p = new DeepSeekProvider(KEY, {
      env: {
        DEEPSEEK_BASE_URL: 'https://ds.example/',
        DEEPSEEK_MODEL_STANDARD: '   ',
        DEEPSEEK_MODEL_STRONG: ' ds-strong ',
      },
    });
    await p.chat(req({ model: 'grok-4.3' }));
    expect(seen.body.model).toBe(DEEPSEEK_DEFAULT_MODEL_STANDARD);
    await p.chat(req({ model: 'grok-4.7' }));
    expect(seen.body.model).toBe('ds-strong');
  });
});
