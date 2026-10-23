import { describe, it, expect } from 'vitest';
import { LLMGateway, enforceReasoning } from '../../../src/server/llm/gateway.js';
import { MockProvider, type MockFault } from '../../../src/server/llm/providers.js';
import { ConfigProvider, StaticConfigSource } from '../../../src/server/llm/config.js';
import { InMemoryLogWriter } from '../../../src/server/llm/log.js';

const msgs = [{ role: 'user' as const, content: 'hello' }];
function setup(faults?: MockFault[]) {
  const provider = new MockProvider({ faults, usage: { tokens_in: 1000, tokens_out: 500 } });
  const log = new InMemoryLogWriter();
  const config = new ConfigProvider(new StaticConfigSource({}), 0);
  const gw = new LLMGateway({ provider, config, log, env: {}, sleep: async () => {} });
  return { gw, provider, log };
}

describe('网关核心', () => {
  it('grok-4.7 即使请求 high 也发 low，并写日志', async () => {
    const { gw, provider, log } = setup();
    await gw.chat({ scene: 'job_analyze', messages: msgs, reasoning: 'high' });
    expect(provider.calls[0]).toMatchObject({ model: 'grok-4.7', reasoning: 'low' });
    expect(log.rows[0]).toMatchObject({ reasoning: 'low', ok: true, attempt: 1 });
    expect(enforceReasoning('grok-4.3')).toBe('low');
  });
  it('4.7 首败降级 4.3 成功', async () => {
    const { gw, log } = setup(['5xx']);
    const r = await gw.chat({ scene: 'job_analyze', messages: msgs });
    expect(r).toMatchObject({ model: 'grok-4.3', attempts: 2 });
    expect(log.rows.map((x) => [x.model, x.ok])).toEqual([
      ['grok-4.7', false],
      ['grok-4.3', true],
    ]);
  });
});
