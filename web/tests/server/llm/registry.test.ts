import { describe, expect, it } from 'vitest';
import { ConfigProvider, StaticConfigSource } from '../../../src/server/llm/config.js';
import { LLMGateway } from '../../../src/server/llm/gateway.js';
import { InMemoryLogWriter } from '../../../src/server/llm/log.js';
import { MockProvider, XaiProvider, providerFromEnv } from '../../../src/server/llm/providers.js';
import { resolveProviders } from '../../../src/server/llm/registry.js';

const MISSING = 'Missing required environment variables: ';

const err = (env: Record<string, string | undefined>) => {
  try {
    resolveProviders(env);
    return '';
  } catch (e) {
    return e instanceof Error ? e.message : '';
  }
};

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
