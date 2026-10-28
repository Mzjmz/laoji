import { describe, expect, it } from 'vitest';
import { delay, http, HttpResponse } from 'msw';
import { server } from '@/mocks/node';
import {
  DEFAULT_OPENAI_BASE_URL,
  OpenAIProvider,
} from '../../../src/server/llm/providers/openai.js';
import { type ProviderRequest } from '../../../src/server/llm/types.js';

const KEY = 'sk-test-openai-Q32-02-secret';
const CHAT = `${DEFAULT_OPENAI_BASE_URL}/chat/completions`;
const EMBED = `${DEFAULT_OPENAI_BASE_URL}/embeddings`;
type Body = Record<string, unknown>;
const messages = [{ role: 'user' as const, content: 'hello' }];

function ask(over: Partial<ProviderRequest> = {}): ProviderRequest {
  return {
    model: 'grok-4.3',
    reasoning: 'low',
    messages,
    max_tokens: 16,
    scene: 'qa',
    signal: new AbortController().signal,
    ...over,
  };
}
function noKey(e: unknown) {
  const err = e as Error;
  expect(`${err.name}\n${err.message}\n${err.stack ?? ''}`).not.toContain(KEY);
}
function openai(opts?: ConstructorParameters<typeof OpenAIProvider>[1]) {
  return new OpenAIProvider(KEY, { env: {}, ...opts });
}
function chatJson(content: string, prompt: number, completion: number, cached = 0) {
  return {
    choices: [{ message: { content } }],
    usage: {
      prompt_tokens: prompt,
      completion_tokens: completion,
      prompt_tokens_details: { cached_tokens: cached },
    },
  };
}
function capture(url: string, respond: () => Response | Promise<Response>) {
  const box = { body: {} as Body, auth: '' };
  server.use(
    http.post(url, async ({ request }) => {
      box.auth = request.headers.get('authorization') ?? '';
      box.body = (await request.json()) as Body;
      return respond();
    }),
  );
  return box;
}
function echoStatus(status: number, headers?: Record<string, string>) {
  server.use(
    http.post(CHAT, ({ request }) =>
      HttpResponse.json({ error: request.headers.get('authorization') }, { status, headers }),
    ),
  );
  return openai()
    .chat(ask())
    .catch((x: unknown) => x);
}

describe('OpenAIProvider MSW 契约', () => {
  it('chat 成功：标准档 gpt-4.1-mini，不发 reasoning_effort，用量映射', async () => {
    const box = capture(CHAT, () => HttpResponse.json(chatJson('好的', 5, 2, 1)));
    expect(await openai().chat(ask())).toEqual({
      content: '好的',
      usage: { tokens_in: 5, tokens_cached: 1, tokens_out: 2 },
    });
    expect(box.auth).toBe(`Bearer ${KEY}`);
    expect(box.body).toEqual({ model: 'gpt-4.1-mini', messages, max_tokens: 16, stream: false });
    expect(JSON.stringify(box.body)).not.toContain(KEY);
  });
  it('stream 分片 + usage', async () => {
    const sse = [
      'data: {"choices":[{"delta":{"content":"你"}}]}',
      'data: {"choices":[{"delta":{"content":"好"}}],"usage":{"prompt_tokens":4,"completion_tokens":2,"prompt_tokens_details":{"cached_tokens":1}}}',
      'data: [DONE]',
      '',
    ].join('\n');
    const box = capture(
      CHAT,
      () => new HttpResponse(sse, { headers: { 'content-type': 'text/event-stream' } }),
    );
    const chunks = [];
    for await (const c of openai().stream(ask())) chunks.push(c);
    expect(chunks).toEqual([
      { type: 'delta', text: '你' },
      { type: 'delta', text: '好' },
      { type: 'done', usage: { tokens_in: 4, tokens_cached: 1, tokens_out: 2 } },
    ]);
    expect(box.body['stream']).toBe(true);
    expect(box.body['model']).toBe('gpt-4.1-mini');
    expect(box.body['stream_options']).toEqual({ include_usage: true });
    expect(box.body).not.toHaveProperty('reasoning_effort');
  });
  it('json_schema 原样透传，强档默认 gpt-4.1 且不发 reasoning_effort', async () => {
    const schema = { name: 'answer', strict: true, schema: { type: 'object' } };
    const box = capture(CHAT, () => HttpResponse.json(chatJson('{"ok":true}', 3, 1)));
    const res = await openai().chat(ask({ model: 'grok-4.7', json_schema: schema }));
    expect(res.content).toBe('{"ok":true}');
    expect(box.body).toMatchObject({
      model: 'gpt-4.1',
      response_format: { type: 'json_schema', json_schema: schema },
    });
    expect(box.body).not.toHaveProperty('reasoning_effort');
  });
  it('embed 固定 1024 维，index 乱序按原顺序排回', async () => {
    const first = Array.from({ length: 1024 }, (_, i) => i / 1024);
    const second = Array.from({ length: 1024 }, (_, i) => (i + 1) / 1024);
    const box = capture(EMBED, () =>
      HttpResponse.json({
        data: [
          { index: 1, embedding: second },
          { index: 0, embedding: first },
        ],
        usage: { prompt_tokens: 8 },
      }),
    );
    const res = await openai().embed({
      model: 'xai:v1@1024',
      texts: ['甲', '乙'],
      dimensions: 1024,
      scene: 'embedding',
      signal: new AbortController().signal,
    });
    expect(box.body).toMatchObject({
      model: 'text-embedding-3-small',
      dimensions: 1024,
      input: ['甲', '乙'],
    });
    expect(res.vectors).toEqual([first, second]);
    expect(res.usage.tokens_in).toBe(8);
  });
  it('401 → 4xx，响应体里的密钥不进错误信息', async () => {
    const e = await echoStatus(401);
    expect(e).toMatchObject({ kind: '4xx', message: 'upstream 401', retryable: false });
    noKey(e);
  });
  it('429 读取 retry-after 秒并换成毫秒', async () => {
    const e = await echoStatus(429, { 'retry-after': '2' });
    expect(e).toMatchObject({ kind: '429', message: 'rate limited', retryAfterMs: 2000 });
    noKey(e);
  });
  it('500 → 5xx', async () => {
    const e = await echoStatus(500);
    expect(e).toMatchObject({ kind: '5xx', message: 'upstream 500', retryable: true });
    noKey(e);
  });
  it('超时 abort → timeout', async () => {
    server.use(
      http.post(CHAT, async () => {
        await delay('infinite');
        return HttpResponse.json({ error: KEY });
      }),
    );
    const ac = new AbortController();
    const pending = openai().chat(ask({ signal: ac.signal }));
    ac.abort();
    const e = await pending.catch((x: unknown) => x);
    expect(e).toMatchObject({ kind: 'timeout', message: 'upstream timeout', retryable: true });
    noKey(e);
  });
  it('推理系列才发 reasoning_effort；空白档位回落默认模型名', async () => {
    const seen: { url: string; body: Body }[] = [];
    server.use(
      http.post('*/chat/completions', async ({ request }) => {
        seen.push({ url: request.url, body: (await request.json()) as Body });
        return HttpResponse.json(chatJson('ok', 1, 1));
      }),
    );
    const names = ['OPENAI_BASE_URL', 'OPENAI_MODEL_STANDARD', 'OPENAI_MODEL_STRONG'] as const;
    const prev = names.map((name) => process.env[name]);
    process.env['OPENAI_BASE_URL'] = 'https://openai.example.test/v1/';
    process.env['OPENAI_MODEL_STANDARD'] = '   ';
    process.env['OPENAI_MODEL_STRONG'] = 'o3-mini';
    try {
      const fromEnv = new OpenAIProvider(KEY);
      await fromEnv.chat(ask());
      await fromEnv.chat(ask({ model: 'grok-4.7', reasoning: 'medium' }));
    } finally {
      names.forEach((name, i) => {
        const value = prev[i];
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      });
    }
    expect(seen[0]?.url).toContain('openai.example.test/v1/chat/completions');
    expect(seen[0]?.body).toMatchObject({ model: 'gpt-4.1-mini' });
    expect(seen[0]?.body).not.toHaveProperty('reasoning_effort');
    expect(seen[1]?.body).toMatchObject({ model: 'o3-mini', reasoning_effort: 'medium' });
  });
});
