import { describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { server } from '@/mocks/node';
import { SupabaseBridgeRepo } from '../../../src/server/bridge/repo.js';
import { assertRequiredEnv } from '../../../src/server/config/required-env.js';
import { EMBEDDING_DIM } from '../../../src/server/llm/config.js';
import { ConfigProvider, StaticConfigSource } from '../../../src/server/llm/config.js';
import { LLMGateway } from '../../../src/server/llm/gateway.js';
import { InMemoryLogWriter } from '../../../src/server/llm/log.js';
import { MockProvider, XaiProvider, providerFromEnv } from '../../../src/server/llm/providers.js';
import { BridgeProvider } from '../../../src/server/llm/providers/bridge.js';
import {
  DEEPSEEK_DEFAULT_BASE_URL,
  DEEPSEEK_DEFAULT_MODEL_STANDARD,
  DEEPSEEK_DEFAULT_MODEL_STRONG,
  DeepSeekProvider,
} from '../../../src/server/llm/providers/deepseek.js';
import {
  DEFAULT_OPENAI_BASE_URL,
  DEFAULT_OPENAI_MODEL_STANDARD,
  DEFAULT_OPENAI_MODEL_STRONG,
  OPENAI_EMBEDDING_DIMENSIONS,
  OPENAI_EMBEDDING_MODEL,
  OpenAIProvider,
} from '../../../src/server/llm/providers/openai.js';
import { resolveProviders } from '../../../src/server/llm/registry.js';
import type {
  EmbedProviderRequest,
  LLMProvider,
  ProviderRequest,
} from '../../../src/server/llm/types.js';

const OPENAI_KEY = 'sk-openai-T37-02-SECRET';
const DEEPSEEK_KEY = 'sk-deepseek-T37-02-SECRET';
const BRIDGE_TOKEN = 'bridge-token-T37-02-SECRET';
const SERVICE_ROLE = 'service-role-T37-02-SECRET';
const ANON_KEY = 'anon-key-T37-02-SECRET';
const SUPABASE_URL = 'http://127.0.0.1:54321';
const CHAT_OPENAI = `${DEFAULT_OPENAI_BASE_URL}/chat/completions`;
const EMBED_OPENAI = `${DEFAULT_OPENAI_BASE_URL}/embeddings`;
const CHAT_DEEPSEEK = `${DEEPSEEK_DEFAULT_BASE_URL}/chat/completions`;
const MISSING = 'Missing required environment variables: ';

const err = (env: Record<string, string | undefined>) => {
  try {
    resolveProviders(env);
    return '';
  } catch (e) {
    return e instanceof Error ? e.message : '';
  }
};

function ask(over: Partial<ProviderRequest> = {}): ProviderRequest {
  return {
    model: 'grok-4.3',
    reasoning: 'low',
    messages: [{ role: 'user', content: 'hi' }],
    max_tokens: 8,
    scene: 'qa',
    signal: new AbortController().signal,
    ...over,
  };
}

function embedReq(dimensions: number): EmbedProviderRequest {
  return {
    model: 'xai:v1@1024',
    texts: ['a'],
    dimensions,
    signal: new AbortController().signal,
    scene: 'embedding',
  };
}

function capture(url: string) {
  const box = { body: {} as Record<string, unknown>, auth: '' };
  server.use(
    http.post(url, async ({ request }) => {
      box.auth = request.headers.get('authorization') ?? '';
      box.body = (await request.json()) as Record<string, unknown>;
      const path = new URL(request.url).pathname;
      if (path.endsWith('/embeddings')) {
        return HttpResponse.json({
          data: [{ index: 0, embedding: [0.25] }],
          usage: { prompt_tokens: 2, completion_tokens: 0 },
        });
      }
      return HttpResponse.json({
        choices: [{ message: { content: 'ok' } }],
        usage: { prompt_tokens: 1, completion_tokens: 1 },
      });
    }),
  );
  return box;
}

function bridgeOf(provider: LLMProvider): { repo: SupabaseBridgeRepo; key: string } {
  const opts = (provider as unknown as { opts: { repo: SupabaseBridgeRepo } }).opts;
  const db = (opts.repo as unknown as { db: { supabaseKey: string } }).db;
  return { repo: opts.repo, key: db.supabaseKey };
}

const PROD = {
  SUPABASE_URL: 'http://127.0.0.1:54321',
  SUPABASE_ANON_KEY: 'anon-prod-T37-02',
  SUPABASE_SERVICE_ROLE_KEY: 'role-prod-T37-02',
  CRON_SECRET: 'cron-prod-T37-02',
  PPT_DOWNLOAD_SIGN_SECRET: 'ppt-prod-T37-02',
  AUTH_USE_SUPABASE_OTP: 'true',
  PREP_REPO: 'supabase',
  PPT_REPO: 'supabase',
  APP_ENV: 'production',
};

function prodMsg(extra: Record<string, string | undefined>): string {
  try {
    assertRequiredEnv({ ...PROD, ...extra });
    return '';
  } catch (e) {
    return e instanceof Error ? e.message : '';
  }
}

describe('Q32-01 registry', () => {
  it('缺省与 providerFromEnv 一致且可拆开，非法值只点名变量', () => {
    const dev = resolveProviders({ APP_ENV: 'dev' });
    expect(dev.chat).toBe(dev.embed);
    expect(dev.chat).toBeInstanceOf(MockProvider);
    expect(providerFromEnv({ APP_ENV: 'dev', XAI_API_KEY: 'k' })).toBeInstanceOf(XaiProvider);
    const keyed = resolveProviders({ APP_ENV: 'dev', XAI_API_KEY: 'k' });
    expect(keyed.chat).toBe(keyed.embed);
    expect(keyed.chat).toBeInstanceOf(XaiProvider);
    expect(
      resolveProviders({ APP_ENV: 'prod', XAI_API_KEY: 'k', LLM_MODE: 'mock' }).chat.name,
    ).toBe('mock');
    const chatMock = resolveProviders({
      APP_ENV: 'prod',
      XAI_API_KEY: 'k',
      LLM_PROVIDER: 'mock',
    });
    expect(chatMock.chat).toBeInstanceOf(MockProvider);
    expect(chatMock.embed).toBeInstanceOf(XaiProvider);
    const embedMock = resolveProviders({
      APP_ENV: 'dev',
      XAI_API_KEY: 'k',
      EMBEDDING_PROVIDER: 'mock',
    });
    expect(embedMock.chat).toBeInstanceOf(XaiProvider);
    expect(embedMock.embed).toBeInstanceOf(MockProvider);
    expect(err({ APP_ENV: 'dev', LLM_PROVIDER: 'openai', XAI_API_KEY: 'sk-UNIQUE' })).toBe(
      `${MISSING}OPENAI_API_KEY`,
    );
    expect(err({ APP_ENV: 'dev', EMBEDDING_PROVIDER: 'openai', XAI_API_KEY: 'sk-UNIQUE' })).toBe(
      `${MISSING}OPENAI_API_KEY`,
    );
    expect(err({ APP_ENV: 'dev', LLM_PROVIDER: 'deepseek', XAI_API_KEY: 'sk-UNIQUE' })).toBe(
      `${MISSING}DEEPSEEK_API_KEY`,
    );
    expect(err({ APP_ENV: 'dev', LLM_PROVIDER: 'bridge', XAI_API_KEY: 'sk-UNIQUE' })).toBe(
      `${MISSING}LLM_BRIDGE_TOKEN`,
    );
    expect(err({ APP_ENV: 'dev', LLM_PROVIDER: 'anthropic', XAI_API_KEY: 'sk-UNIQUE' })).toBe(
      'LLM_PROVIDER provider_not_available',
    );
    const deepseekEmbed = err({
      APP_ENV: 'dev',
      XAI_API_KEY: 'sk-UNIQUE',
      EMBEDDING_PROVIDER: 'deepseek',
    });
    expect(deepseekEmbed).toBe('EMBEDDING_PROVIDER rejected');
    expect(deepseekEmbed).not.toContain('sk-UNIQUE');
    const bridgeEmbed = err({
      APP_ENV: 'dev',
      XAI_API_KEY: 'sk-UNIQUE',
      EMBEDDING_PROVIDER: 'bridge',
    });
    expect(bridgeEmbed).toBe('EMBEDDING_PROVIDER rejected');
    expect(bridgeEmbed).not.toContain('sk-UNIQUE');
  });

  it('embed 优先 embedProvider，未传则用 provider', async () => {
    const chat = new MockProvider();
    const embed = new MockProvider();
    const base = {
      config: new ConfigProvider(new StaticConfigSource({}), 0),
      env: {},
    };
    const split = new LLMGateway({
      ...base,
      provider: chat,
      embedProvider: embed,
      log: new InMemoryLogWriter(),
    });
    await split.embed(['a'], 'embedding');
    await split.chat({ scene: 'qa', messages: [{ role: 'user', content: 'hi' }] });
    expect(embed.embedCalls).toHaveLength(1);
    expect(chat.embedCalls).toHaveLength(0);
    expect(chat.calls).toHaveLength(1);
    await new LLMGateway({ ...base, provider: chat, log: new InMemoryLogWriter() }).embed(
      ['b'],
      'embedding',
    );
    expect(chat.embedCalls).toHaveLength(1);
  });
});

describe('T37-02 registry', () => {
  it('每个名字成功或拒绝，错误不含密钥', () => {
    expect(err({ APP_ENV: 'production' })).toBe('生产环境必须设置 XAI_API_KEY');
    expect(err({ APP_ENV: 'production', XAI_API_KEY: '   ' })).toBe('生产环境必须设置 XAI_API_KEY');
    for (const empty of [undefined, '', '   '] as const) {
      expect(err({ APP_ENV: 'dev', LLM_PROVIDER: 'openai', OPENAI_API_KEY: empty })).toBe(
        `${MISSING}OPENAI_API_KEY`,
      );
      expect(err({ APP_ENV: 'dev', LLM_PROVIDER: 'deepseek', DEEPSEEK_API_KEY: empty })).toBe(
        `${MISSING}DEEPSEEK_API_KEY`,
      );
      expect(err({ APP_ENV: 'staging', LLM_PROVIDER: 'bridge', LLM_BRIDGE_TOKEN: empty })).toBe(
        `${MISSING}LLM_BRIDGE_TOKEN`,
      );
    }
    const wrongCase = err({
      APP_ENV: 'dev',
      LLM_PROVIDER: 'OpenAI',
      OPENAI_API_KEY: OPENAI_KEY,
    });
    expect(wrongCase).toBe('LLM_PROVIDER provider_not_available');
    expect(wrongCase).not.toContain(OPENAI_KEY);
    const embedUnknown = err({
      APP_ENV: 'dev',
      EMBEDDING_PROVIDER: 'anthropic',
      XAI_API_KEY: 'sk-UNIQUE',
    });
    expect(embedUnknown).toBe('EMBEDDING_PROVIDER provider_not_available');
    expect(embedUnknown).not.toContain('sk-UNIQUE');
    const embedDeepseek = err({
      APP_ENV: 'dev',
      DEEPSEEK_API_KEY: DEEPSEEK_KEY,
      EMBEDDING_PROVIDER: 'deepseek',
    });
    expect(embedDeepseek).toBe('EMBEDDING_PROVIDER rejected');
    expect(embedDeepseek).not.toContain(DEEPSEEK_KEY);
    const embedBridge = err({
      APP_ENV: 'dev',
      LLM_BRIDGE_TOKEN: BRIDGE_TOKEN,
      EMBEDDING_PROVIDER: 'bridge',
    });
    expect(embedBridge).toBe('EMBEDDING_PROVIDER rejected');
    expect(embedBridge).not.toContain(BRIDGE_TOKEN);
    const noUrl = err({
      APP_ENV: 'dev',
      LLM_PROVIDER: 'bridge',
      LLM_BRIDGE_TOKEN: BRIDGE_TOKEN,
    });
    expect(noUrl).toBe('supabase env missing: SUPABASE_URL');
    expect(noUrl).not.toContain(BRIDGE_TOKEN);
    const noRole = err({
      APP_ENV: 'dev',
      LLM_PROVIDER: 'bridge',
      LLM_BRIDGE_TOKEN: BRIDGE_TOKEN,
      SUPABASE_URL,
      SUPABASE_ANON_KEY: ANON_KEY,
    });
    expect(noRole).toBe('supabase env missing: SUPABASE_SERVICE_ROLE_KEY');
    expect(noRole).not.toContain(BRIDGE_TOKEN);
    expect(noRole).not.toContain(ANON_KEY);
  });

  it('两槽同名共用一个实例，不同名字各建一个', () => {
    const openaiBoth = resolveProviders({
      APP_ENV: 'dev',
      LLM_PROVIDER: 'openai',
      EMBEDDING_PROVIDER: 'openai',
      OPENAI_API_KEY: OPENAI_KEY,
    });
    expect(openaiBoth.chat).toBe(openaiBoth.embed);
    expect(openaiBoth.chat).toBeInstanceOf(OpenAIProvider);
    const mockBoth = resolveProviders({
      APP_ENV: 'dev',
      LLM_PROVIDER: 'mock',
      EMBEDDING_PROVIDER: 'mock',
    });
    expect(mockBoth.chat).toBe(mockBoth.embed);
    expect(mockBoth.chat).toBeInstanceOf(MockProvider);
    const split = resolveProviders({
      APP_ENV: 'dev',
      XAI_API_KEY: 'xai-key',
      LLM_PROVIDER: 'deepseek',
      EMBEDDING_PROVIDER: 'openai',
      DEEPSEEK_API_KEY: DEEPSEEK_KEY,
      OPENAI_API_KEY: OPENAI_KEY,
    });
    expect(split.chat).toBeInstanceOf(DeepSeekProvider);
    expect(split.embed).toBeInstanceOf(OpenAIProvider);
    expect(split.chat).not.toBe(split.embed);
    const xaiMock = resolveProviders({ APP_ENV: 'dev', EMBEDDING_PROVIDER: 'mock' });
    expect(xaiMock.chat).toBeInstanceOf(MockProvider);
    expect(xaiMock.embed).toBeInstanceOf(MockProvider);
    expect(xaiMock.chat).not.toBe(xaiMock.embed);
  });

  it('openai 只读模型变量，向量只发 1024，假 fetch 不出网', async () => {
    expect(OPENAI_EMBEDDING_DIMENSIONS).toBe(1024);
    expect(EMBEDDING_DIM).toBe(OPENAI_EMBEDDING_DIMENSIONS);
    const chat = capture(CHAT_OPENAI);
    const embed = capture(EMBED_OPENAI);
    const resolved = resolveProviders({
      APP_ENV: 'dev',
      LLM_PROVIDER: 'openai',
      EMBEDDING_PROVIDER: 'openai',
      OPENAI_API_KEY: OPENAI_KEY,
      OPENAI_MODEL: 'ignored-model',
    });
    await resolved.chat.chat(ask());
    expect(chat.body['model']).toBe(DEFAULT_OPENAI_MODEL_STANDARD);
    await resolved.chat.chat(ask({ model: 'grok-4.7' }));
    expect(chat.body['model']).toBe(DEFAULT_OPENAI_MODEL_STRONG);
    expect(chat.auth).toBe(`Bearer ${OPENAI_KEY}`);
    expect(JSON.stringify(chat.body)).not.toContain(OPENAI_KEY);
    await resolved.embed.embed(embedReq(3));
    expect(embed.body['model']).toBe(OPENAI_EMBEDDING_MODEL);
    expect(embed.body['dimensions']).toBe(OPENAI_EMBEDDING_DIMENSIONS);
    expect(JSON.stringify(embed.body)).not.toContain(OPENAI_KEY);
    const named = capture(CHAT_OPENAI);
    const custom = resolveProviders({
      APP_ENV: 'dev',
      LLM_PROVIDER: 'openai',
      EMBEDDING_PROVIDER: 'mock',
      OPENAI_API_KEY: OPENAI_KEY,
      OPENAI_MODEL_STANDARD: '   ',
      OPENAI_MODEL_STRONG: 'strong-custom',
    });
    await custom.chat.chat(ask());
    expect(named.body['model']).toBe(DEFAULT_OPENAI_MODEL_STANDARD);
    await custom.chat.chat(ask({ model: 'grok-4.7' }));
    expect(named.body['model']).toBe('strong-custom');
  });

  it('deepseek 只读模型变量，假 fetch 不出网', async () => {
    const box = capture(CHAT_DEEPSEEK);
    const resolved = resolveProviders({
      APP_ENV: 'dev',
      LLM_PROVIDER: 'deepseek',
      EMBEDDING_PROVIDER: 'xai',
      XAI_API_KEY: 'xai-key',
      DEEPSEEK_API_KEY: DEEPSEEK_KEY,
      DEEPSEEK_MODEL: 'ignored-model',
    });
    expect(resolved.chat).toBeInstanceOf(DeepSeekProvider);
    expect(resolved.embed).toBeInstanceOf(XaiProvider);
    expect(resolved.chat).not.toBe(resolved.embed);
    await resolved.chat.chat(ask());
    expect(box.body['model']).toBe(DEEPSEEK_DEFAULT_MODEL_STANDARD);
    await resolved.chat.chat(ask({ model: 'grok-4.7' }));
    expect(box.body['model']).toBe(DEEPSEEK_DEFAULT_MODEL_STRONG);
    expect(box.auth).toBe(`Bearer ${DEEPSEEK_KEY}`);
    expect(JSON.stringify(box.body)).not.toContain(DEEPSEEK_KEY);
    const named = capture(CHAT_DEEPSEEK);
    const custom = resolveProviders({
      APP_ENV: 'dev',
      LLM_PROVIDER: 'deepseek',
      DEEPSEEK_API_KEY: DEEPSEEK_KEY,
      DEEPSEEK_MODEL_STANDARD: 'ds-std',
      DEEPSEEK_MODEL_STRONG: '   ',
    });
    await custom.chat.chat(ask());
    expect(named.body['model']).toBe('ds-std');
    await custom.chat.chat(ask({ model: 'grok-4.7' }));
    expect(named.body['model']).toBe(DEEPSEEK_DEFAULT_MODEL_STRONG);
  });

  it('bridge 用 service role 仓库构造且不发请求', () => {
    const orig = globalThis.fetch;
    const calls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      calls.push(String(input));
      throw new Error('unexpected fetch');
    }) as typeof fetch;
    try {
      const resolved = resolveProviders({
        APP_ENV: 'dev',
        LLM_PROVIDER: 'bridge',
        EMBEDDING_PROVIDER: 'mock',
        LLM_BRIDGE_TOKEN: BRIDGE_TOKEN,
        SUPABASE_URL,
        SUPABASE_ANON_KEY: ANON_KEY,
        SUPABASE_SERVICE_ROLE_KEY: SERVICE_ROLE,
      });
      expect(resolved.chat).toBeInstanceOf(BridgeProvider);
      expect(resolved.embed).toBeInstanceOf(MockProvider);
      expect(resolved.chat).not.toBe(resolved.embed);
      const held = bridgeOf(resolved.chat);
      expect(held.repo).toBeInstanceOf(SupabaseBridgeRepo);
      expect(held.key).toBe(SERVICE_ROLE);
      expect(held.key).not.toBe(ANON_KEY);
      expect(calls).toEqual([]);
    } finally {
      globalThis.fetch = orig;
    }
  });

  it('production 下 bridge 与 mock 仍被 Q32-05 拦截', () => {
    expect(prodMsg({ LLM_PROVIDER: 'bridge' })).toBe('Forbidden in production: LLM_PROVIDER');
    expect(prodMsg({ LLM_PROVIDER: 'mock' })).toBe('Forbidden in production: LLM_PROVIDER');
    expect(prodMsg({ EMBEDDING_PROVIDER: 'mock' })).toBe(
      'Forbidden in production: EMBEDDING_PROVIDER',
    );
    const both = prodMsg({ LLM_PROVIDER: 'bridge', LLM_BRIDGE_TOKEN: BRIDGE_TOKEN });
    expect(both).toBe('Forbidden in production: LLM_PROVIDER, LLM_BRIDGE_TOKEN');
    expect(both).not.toContain(BRIDGE_TOKEN);
    expect(prodMsg({ APP_ENV: 'dev', VERCEL_ENV: 'production', LLM_PROVIDER: 'mock' })).toBe(
      'Forbidden in production: LLM_PROVIDER',
    );
    expect(() =>
      assertRequiredEnv({ APP_ENV: 'dev', LLM_PROVIDER: 'bridge', LLM_BRIDGE_TOKEN: 'present' }),
    ).not.toThrow();
  });
});
