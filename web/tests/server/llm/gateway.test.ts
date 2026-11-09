import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import {
  LLMGateway,
  MockProvider,
  ConfigProvider,
  StaticConfigSource,
  InMemoryLogWriter,
  InMemoryEventWriter,
  LLMError,
  REQUEST_DEADLINE_MARGIN_MS,
  UpstreamError,
  attemptTimeoutMs,
  type LLMProvider,
  type MockFault,
  type Usage,
} from '../../../src/server/llm/index.js';

interface ErrorSpecFile {
  copy: Record<string, string>;
  errors: { code: string; status: number; keys: string[] }[];
}
const errorSpec = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '../../../../docs/spec/error-codes.json'), 'utf8'),
) as ErrorSpecFile;
function errorRow(code: string) {
  const row = errorSpec.errors.find((e) => e.code === code);
  if (!row) throw new Error(`error-codes.json 缺少 ${code}`);
  return row;
}

const msgs = [{ role: 'user' as const, content: 'hello' }];
function setup(
  opts: {
    faults?: MockFault[];
    cfg?: Record<string, unknown>;
    env?: Record<string, string>;
    timeout?: number;
  } = {},
) {
  const provider = new MockProvider({
    faults: opts.faults,
    usage: { tokens_in: 1000, tokens_out: 500 },
  });
  const src = new StaticConfigSource(opts.cfg ?? {});
  const log = new InMemoryLogWriter();
  const sleeps: number[] = [];
  const gw = new LLMGateway({
    provider,
    config: new ConfigProvider(src, 0),
    log,
    env: opts.env ?? {},
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    timeoutMsOverride: opts.timeout,
  });
  return { gw, provider, log, src, sleeps };
}

describe('reasoning low 强制', () => {
  it('grok-4.7 即使请求 high 也发 low', async () => {
    const { gw, provider, log } = setup();
    await gw.chat({ scene: 'job_analyze', messages: msgs, reasoning: 'high' });
    expect(provider.calls[0]!.model).toBe('grok-4.7');
    expect(provider.calls[0]!.reasoning).toBe('low');
    expect(log.rows[0]!.reasoning).toBe('low');
  });
  it('配置把场景改到 4.7 时同样强制 low', async () => {
    const { gw, provider } = setup({ cfg: { model_routes: { qa: { model: 'grok-4.7' } } } });
    await gw.chat({ scene: 'qa', messages: msgs, reasoning: 'high' });
    expect(provider.calls[0]!).toMatchObject({ model: 'grok-4.7', reasoning: 'low' });
  });
});

describe('路由', () => {
  it('默认路由', async () => {
    const { gw, provider } = setup();
    for (const s of ['job_analyze', 'job_questions', 'ppt_outline', 'ppt_content'] as const)
      await gw.chat({ scene: s, messages: msgs });
    for (const s of ['qa', 'organize', 'job_match', 'job_plan'] as const)
      await gw.chat({ scene: s, messages: msgs });
    expect(provider.calls.map((c) => c.model)).toEqual([
      ...Array(4).fill('grok-4.7'),
      ...Array(4).fill('grok-4.3'),
    ]);
  });
  it('system_config.model_routes 覆盖，且 TTL 过后生效', async () => {
    let t = 0;
    const src = new StaticConfigSource({});
    const cp = new ConfigProvider(src, 60_000, () => t);
    const provider = new MockProvider();
    const gw = new LLMGateway({ provider, config: cp, log: new InMemoryLogWriter(), env: {} });
    await gw.chat({ scene: 'job_analyze', messages: msgs });
    src.values = { model_routes: { job_analyze: { model: 'grok-4.3', max_tokens: 1234 } } };
    t = 59_000;
    await gw.chat({ scene: 'job_analyze', messages: msgs });
    t = 60_001;
    await gw.chat({ scene: 'job_analyze', messages: msgs });
    expect(provider.calls.map((c) => c.model)).toEqual(['grok-4.7', 'grok-4.7', 'grok-4.3']);
    expect(provider.calls[2]!.max_tokens).toBe(1234);
  });
});

describe('重试与降级', () => {
  it('4.3 5xx 一次后成功（含退避）', async () => {
    const { gw, log, sleeps } = setup({ faults: ['5xx'] });
    const r = await gw.chat({ scene: 'qa', messages: msgs });
    expect(r.attempts).toBe(2);
    expect(r.model).toBe('grok-4.3');
    expect(sleeps.length).toBe(1);
    expect(sleeps[0]).toBeGreaterThan(0);
    expect(log.rows.map((x) => x.ok)).toEqual([false, true]);
  });
  it('4.7 首败降级 4.3 成功', async () => {
    const { gw, log } = setup({ faults: ['5xx'] });
    const r = await gw.chat({ scene: 'job_analyze', messages: msgs, step: 1 });
    expect(r.model).toBe('grok-4.3');
    expect(log.rows.map((x) => [x.model, x.ok, x.scene, x.step])).toEqual([
      ['grok-4.7', false, 'job_analyze', 1],
      ['grok-4.3', true, 'job_analyze', 1],
    ]);
  });
  it('4.7 重试用尽：4.7→4.3→4.3，返回 AI_UPSTREAM_ERROR 502', async () => {
    const { gw, provider } = setup({ faults: ['5xx', '5xx', '5xx'] });
    const e = await gw.chat({ scene: 'ppt_outline', messages: msgs }).catch((x) => x);
    expect(e).toBeInstanceOf(LLMError);
    expect(e.code).toBe('AI_UPSTREAM_ERROR');
    expect(e.httpStatus).toBe(502);
    expect(provider.calls.map((c) => c.model)).toEqual(['grok-4.7', 'grok-4.3', 'grok-4.3']);
  });
  it('重试上限可配置', async () => {
    const { gw, provider } = setup({ faults: ['5xx', '5xx', '5xx'], cfg: { llm_max_retries: 1 } });
    await expect(gw.chat({ scene: 'qa', messages: msgs })).rejects.toMatchObject({
      code: 'AI_UPSTREAM_ERROR',
    });
    expect(provider.calls.length).toBe(2);
  });
  it('expect_json 时 malformed 视为可重试', async () => {
    const { gw } = setup({ faults: ['malformed'] });
    const r = await gw.chat({ scene: 'job_match', messages: msgs, expect_json: true });
    expect(r.attempts).toBe(2);
  });
  it('超时全部用尽 → AI_TIMEOUT 504', async () => {
    const { gw, log } = setup({ faults: ['timeout', 'timeout', 'timeout'], timeout: 20 });
    await expect(gw.chat({ scene: 'qa', messages: msgs })).rejects.toMatchObject({
      code: 'AI_TIMEOUT',
      httpStatus: 504,
    });
    expect(log.rows.map((r) => r.error)).toEqual(['timeout', 'timeout', 'timeout']);
  });
});

describe('熔断', () => {
  it('默认关闭：花费再高也放行', async () => {
    const { gw, log } = setup();
    log.extraSpend = 100;
    await expect(gw.chat({ scene: 'qa', messages: msgs })).resolves.toBeTruthy();
  });
  it('开启且超预算 → 503 AI_CIRCUIT_OPEN，不调上游', async () => {
    const { gw, log, provider } = setup({
      cfg: { circuit_enabled: 'true', daily_budget_usd: '5' },
    });
    log.extraSpend = 5;
    const e = await gw.chat({ scene: 'qa', messages: msgs }).catch((x) => x);
    expect(e).toMatchObject({ code: 'AI_CIRCUIT_OPEN', httpStatus: 503 });
    expect(provider.calls.length).toBe(0);
    expect(log.rows.length).toBe(0);
  });
});

describe('成本与日志', () => {
  it('每次尝试写一行，字段齐全', async () => {
    const { gw, log } = setup({ faults: ['5xx'] });
    await gw.chat({
      scene: 'job_match',
      messages: msgs,
      user_id: 'u1',
      job_card_id: 'c1',
      step: 2,
      counted: true,
      redacted_count: 3,
    });
    expect(log.rows.length).toBe(2);
    expect(log.rows[1]).toMatchObject({
      scene: 'job_match',
      step: 2,
      model: 'grok-4.3',
      reasoning: 'low',
      tokens_in: 1000,
      tokens_out: 500,
      cost_usd: 0.0025,
      user_id: 'u1',
      job_card_id: 'c1',
      redacted_count: 3,
      counted: true,
      ok: true,
      attempt: 2,
    });
    expect(log.rows[0]).toMatchObject({ ok: false, error: '5xx', attempt: 1 });
  });
});

describe('测试钩子 MOCK_LLM_FAULT', () => {
  it('APP_ENV 未设（按生产）时即便开关为 true 也忽略', async () => {
    const { gw } = setup({ env: { MOCK_LLM_FAULT: '5xx', TEST_HOOKS_ENABLED: 'true' } });
    await expect(gw.chat({ scene: 'qa', messages: msgs })).resolves.toMatchObject({ attempts: 1 });
  });
  it('TEST_HOOKS_ENABLED 未开时忽略', async () => {
    const { gw } = setup({ env: { MOCK_LLM_FAULT: '5xx' } });
    await expect(gw.chat({ scene: 'qa', messages: msgs })).resolves.toMatchObject({ attempts: 1 });
  });
  it('开启后注入 5xx', async () => {
    const { gw } = setup({
      env: { MOCK_LLM_FAULT: '5xx', TEST_HOOKS_ENABLED: 'true', APP_ENV: 'staging' },
    });
    await expect(gw.chat({ scene: 'qa', messages: msgs })).rejects.toMatchObject({
      code: 'AI_UPSTREAM_ERROR',
    });
  });
  it('开启后注入 timeout', async () => {
    const { gw } = setup({
      env: { MOCK_LLM_FAULT: 'timeout', TEST_HOOKS_ENABLED: 'true', APP_ENV: 'staging' },
      timeout: 10,
    });
    await expect(gw.chat({ scene: 'qa', messages: msgs })).rejects.toMatchObject({
      code: 'AI_TIMEOUT',
    });
  });
  it('开启后注入 malformed（expect_json）', async () => {
    const { gw } = setup({
      env: { MOCK_LLM_FAULT: 'malformed', TEST_HOOKS_ENABLED: 'true', APP_ENV: 'staging' },
    });
    await expect(
      gw.chat({ scene: 'job_plan', messages: msgs, expect_json: true }),
    ).rejects.toMatchObject({ code: 'AI_UPSTREAM_ERROR' });
  });
});

describe('流式', () => {
  it('输出 delta 与 done，并记日志', async () => {
    const { gw, log } = setup();
    let text = '';
    let done = false;
    for await (const c of gw.stream({ scene: 'qa', messages: msgs })) {
      if (c.type === 'delta') text += c.text;
      else done = true;
    }
    expect(text).toContain('mock');
    expect(done).toBe(true);
    expect(log.rows[0]!.ok).toBe(true);
  });
  it('首个 delta 前失败会重试', async () => {
    const { gw, log } = setup({ faults: ['5xx'] });
    for await (const chunk of gw.stream({ scene: 'qa', messages: msgs })) {
      expect(chunk.type === 'delta' || chunk.type === 'done').toBe(true);
    }
    expect(log.rows.map((r) => r.ok)).toEqual([false, true]);
  });
});

describe('熔断事件 llm_circuit_open（§6.1）', () => {
  it('熔断时不写 llm_call_log，写 event 且同日 5 分钟节流，跨日可再记', async () => {
    const provider = new MockProvider();
    const log = new InMemoryLogWriter();
    log.extraSpend = 20;
    const events = new InMemoryEventWriter();
    let t = Date.parse('2026-10-23T02:00:00Z'); // 上海 10:00
    const gw = new LLMGateway({
      provider,
      log,
      events,
      env: {},
      now: () => t,
      config: new ConfigProvider(
        new StaticConfigSource({ circuit_enabled: true, daily_budget_usd: 15 }),
        0,
      ),
    });
    const call = () => gw.chat({ scene: 'qa', messages: msgs });
    await expect(call()).rejects.toMatchObject({ code: 'AI_CIRCUIT_OPEN' });
    t += 60_000;
    await expect(call()).rejects.toMatchObject({ code: 'AI_CIRCUIT_OPEN' });
    expect(events.rows).toHaveLength(1);
    expect(events.rows[0]).toMatchObject({
      name: 'llm_circuit_open',
      props: { budget_usd: 15, day: '2026-10-23' },
    });
    t += 4 * 60_000;
    await expect(call()).rejects.toThrow();
    expect(events.rows).toHaveLength(2);
    t = Date.parse('2026-10-23T16:00:30Z'); // 上海次日 00:00:30
    await expect(call()).rejects.toThrow();
    expect(events.rows).toHaveLength(3);
    expect(log.rows).toHaveLength(0);
  });
});

describe('熔断打开（fake timers）', () => {
  it('503 AI_CIRCUIT_OPEN、不写 llm_call_log、事件 5 分钟内至多一次、不计配额', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-23T02:00:00Z'));
    try {
      const provider = new MockProvider();
      const log = new InMemoryLogWriter();
      log.extraSpend = 20;
      const events = new InMemoryEventWriter();
      const gw = new LLMGateway({
        provider,
        log,
        events,
        env: {},
        config: new ConfigProvider(
          new StaticConfigSource({ circuit_enabled: true, daily_budget_usd: 15 }),
          0,
        ),
      });
      const call = () =>
        gw.chat({ scene: 'job_match', messages: msgs, user_id: 'u1', counted: true });
      const opened = () => events.rows.filter((e) => e.name === 'llm_circuit_open').length;
      for (let i = 0; i < 5; i++) {
        await expect(call()).rejects.toMatchObject({ code: 'AI_CIRCUIT_OPEN', httpStatus: 503 });
        vi.advanceTimersByTime(60_000);
      }
      expect(opened()).toBe(1);
      await expect(call()).rejects.toMatchObject({ code: 'AI_CIRCUIT_OPEN' });
      expect(opened()).toBe(2);
      expect(log.rows).toHaveLength(0);
      expect(log.rows.filter((r) => r.counted)).toHaveLength(0);
      expect(provider.calls).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

const ZERO_USAGE: Usage = { tokens_in: 1, tokens_cached: 0, tokens_out: 1 };

/**
 * 计次钩子：网关没有单独的配额回调。llm_call_log 上 ok 且 counted 的一行就是一次成功计次。
 * MOCK_LLM_FAULT 只注入故障，观察不到计次，所以不改 testHooks。
 */
function openCounted(provider: LLMProvider, cfg: Record<string, unknown> = {}, timeout?: number) {
  const log = new InMemoryLogWriter();
  const hook = vi.fn();
  const write = log.write.bind(log);
  log.write = async (row) => {
    if (row.ok && row.counted) hook(row);
    await write(row);
  };
  const gw = new LLMGateway({
    provider,
    config: new ConfigProvider(new StaticConfigSource(cfg), 0),
    log,
    env: {},
    sleep: async () => {},
    timeoutMsOverride: timeout,
  });
  return { gw, log, hook };
}

describe('AC-08-4 失败与中断不计次', () => {
  it('对照：成功且 counted 的流式调用，计次钩子 1 次', async () => {
    const { gw, hook } = openCounted(new MockProvider());
    let done = false;
    for await (const chunk of gw.stream({ scene: 'qa', messages: msgs, counted: true })) {
      if (chunk.type === 'done') done = true;
    }
    expect(done).toBe(true);
    expect(hook).toHaveBeenCalledTimes(1);
  });

  it('AC-08-4 流式中途 abort，计次钩子调用 0 次', async () => {
    const ac = new AbortController();
    let release!: () => void;
    const paused = new Promise<void>((resolve) => {
      release = resolve;
    });
    let sawAbort = false;
    const provider: LLMProvider = {
      name: 'abort-midway',
      async chat() {
        throw new Error('unused');
      },
      async embed() {
        throw new Error('unused');
      },
      async *stream(req) {
        yield { type: 'delta', text: '生成到一半' };
        await paused;
        sawAbort = req.signal.aborted;
        if (req.signal.aborted) throw new UpstreamError('network', 'client abort');
        yield { type: 'done', usage: ZERO_USAGE };
      },
    };
    const { gw, hook, log } = openCounted(provider);
    const iter = gw
      .stream({ scene: 'qa', messages: msgs, signal: ac.signal, counted: true })
      [Symbol.asyncIterator]();
    const first = await iter.next();
    expect(first.value).toMatchObject({ type: 'delta' });
    ac.abort();
    release();
    let outcome = 'pending';
    try {
      const next = await iter.next();
      outcome = next.done ? 'closed' : (next.value?.type ?? 'chunk');
    } catch (e) {
      outcome = e instanceof LLMError ? e.code : 'throw';
    }
    expect(hook).toHaveBeenCalledTimes(0);
    expect(log.rows).toHaveLength(1);
    expect(log.rows[0]).toMatchObject({ ok: false, counted: false });
    expect(sawAbort).toBe(true);
    expect(outcome).not.toBe('done');
  });

  it('AC-08-4 上游 5xx 返回 AI_UPSTREAM_ERROR，计次钩子调用 0 次', async () => {
    const row = errorRow('AI_UPSTREAM_ERROR');
    const { gw, hook } = openCounted(new MockProvider({ faults: ['5xx', '5xx', '5xx'] }));
    const e = await gw.chat({ scene: 'qa', messages: msgs, counted: true }).catch((x) => x);
    expect(e).toBeInstanceOf(LLMError);
    expect(e.code).toBe('AI_UPSTREAM_ERROR');
    expect(e.code).toBe(row.code);
    expect(e.httpStatus).toBe(row.status);
    expect(hook).toHaveBeenCalledTimes(0);
  });

  it('AC-08-4 上游超时返回 AI_TIMEOUT，计次钩子调用 0 次', async () => {
    // error-codes.json 把超时单列为 AI_TIMEOUT/504，与 5xx 的 AI_UPSTREAM_ERROR 分开。不计次与 5xx 相同。
    const row = errorRow('AI_TIMEOUT');
    const { gw, hook } = openCounted(
      new MockProvider({ faults: ['timeout', 'timeout', 'timeout'] }),
      {},
      20,
    );
    const e = await gw.chat({ scene: 'qa', messages: msgs, counted: true }).catch((x) => x);
    expect(e).toBeInstanceOf(LLMError);
    expect(e.code).toBe('AI_TIMEOUT');
    expect(e.code).toBe(row.code);
    expect(e.httpStatus).toBe(row.status);
    expect(hook).toHaveBeenCalledTimes(0);
  });

  it('AC-08-4 熔断错误码对齐 error-codes.json 的 ai.circuit_open，计次钩子调用 0 次', async () => {
    const row = errorSpec.errors.find((e) => e.keys.includes('ai.circuit_open'));
    expect(row?.keys).toContain('ai.circuit_open');
    const { gw, hook, log } = openCounted(new MockProvider(), {
      circuit_enabled: true,
      daily_budget_usd: 5,
    });
    log.extraSpend = 5;
    const e = await gw.chat({ scene: 'qa', messages: msgs, counted: true }).catch((x) => x);
    expect(e).toBeInstanceOf(LLMError);
    expect(e.code).toBe(row?.code);
    expect(e.httpStatus).toBe(row?.status);
    expect(hook).toHaveBeenCalledTimes(0);
  });

  it('超过场景 timeout_ms 返回 AI_TIMEOUT，counted=false，计次钩子 0 次', async () => {
    vi.useFakeTimers();
    try {
      const row = errorRow('AI_TIMEOUT');
      let attempts = 0;
      const provider: LLMProvider = {
        name: 'slow',
        async chat(req) {
          attempts += 1;
          await new Promise<never>((_, reject) => {
            const onAbort = () => reject(new Error('aborted'));
            if (req.signal.aborted) onAbort();
            else req.signal.addEventListener('abort', onAbort, { once: true });
          });
          throw new Error('unreachable');
        },
        async embed() {
          throw new Error('unused');
        },
        async *stream() {
          throw new Error('unused');
        },
      };
      const { gw, hook, log } = openCounted(provider);
      const pending = gw.chat({ scene: 'qa', messages: msgs, counted: true }).catch((x) => x);
      for (let i = 0; i < 3; i++) await vi.advanceTimersByTimeAsync(60_000);
      const e = await pending;
      expect(e).toBeInstanceOf(LLMError);
      expect(e.code).toBe('AI_TIMEOUT');
      expect(e.code).toBe(row.code);
      expect(e.httpStatus).toBe(row.status);
      expect(attempts).toBe(3);
      expect(log.rows).toHaveLength(3);
      expect(
        log.rows.every((r) => r.ok === false && r.counted === false && r.error === 'timeout'),
      ).toBe(true);
      expect(hook).toHaveBeenCalledTimes(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('上游 5xx 返回 AI_UPSTREAM_ERROR，记录 counted=false', async () => {
    const row = errorRow('AI_UPSTREAM_ERROR');
    const { gw, hook, log } = openCounted(new MockProvider({ faults: ['5xx', '5xx', '5xx'] }));
    const e = await gw.chat({ scene: 'qa', messages: msgs, counted: true }).catch((x) => x);
    expect(e).toBeInstanceOf(LLMError);
    expect(e.code).toBe('AI_UPSTREAM_ERROR');
    expect(e.code).toBe(row.code);
    expect(e.httpStatus).toBe(row.status);
    expect(log.rows).toHaveLength(3);
    expect(log.rows.every((r) => r.ok === false && r.counted === false && r.error === '5xx')).toBe(
      true,
    );
    expect(hook).toHaveBeenCalledTimes(0);
  });

  it('成功调用计次一次', async () => {
    const { gw, hook, log } = openCounted(new MockProvider({ faults: ['5xx'] }));
    const r = await gw.chat({ scene: 'qa', messages: msgs, counted: true });
    expect(r.attempts).toBe(2);
    expect(hook).toHaveBeenCalledTimes(1);
    expect(log.rows.map((row) => [row.ok, row.counted])).toEqual([
      [false, false],
      [true, true],
    ]);
  });
});

describe('请求截止', () => {
  const now = 1_700_000_000_000;

  it('单次超时取路由与截止前 2 秒的较小值', () => {
    expect(attemptTimeoutMs(60_000, undefined, now)).toBe(60_000);
    expect(attemptTimeoutMs(60_000, now + REQUEST_DEADLINE_MARGIN_MS, now)).toBeNull();
    expect(attemptTimeoutMs(60_000, now + REQUEST_DEADLINE_MARGIN_MS + 5_000, now)).toBe(5_000);
    expect(attemptTimeoutMs(4_000, now + REQUEST_DEADLINE_MARGIN_MS + 9_000, now)).toBe(4_000);
  });

  it('余量不足 2 秒不发上游并记 timeout', async () => {
    const provider = new MockProvider();
    const log = new InMemoryLogWriter();
    const gw = new LLMGateway({
      provider,
      config: new ConfigProvider(new StaticConfigSource({}), 0),
      log,
      env: {},
      now: () => now,
    });
    const deadlineAt = now + REQUEST_DEADLINE_MARGIN_MS;
    await expect(
      gw.chat({ scene: 'job_analyze', messages: msgs, deadlineAt }),
    ).rejects.toMatchObject({ code: 'AI_TIMEOUT', httpStatus: 504 });
    expect(provider.calls).toHaveLength(0);
    expect(log.rows).toEqual([
      expect.objectContaining({
        error: 'timeout',
        ok: false,
        counted: false,
        scene: 'job_analyze',
      }),
    ]);
    const stream = gw.stream({ scene: 'qa', messages: msgs, deadlineAt: now + 1_999 });
    await expect(stream[Symbol.asyncIterator]().next()).rejects.toMatchObject({
      code: 'AI_TIMEOUT',
    });
    expect(provider.calls).toHaveLength(0);
    expect(log.rows[1]).toMatchObject({ error: 'timeout', ok: false, scene: 'qa' });
  });
});

const ZERO = { tokens_in: 0, tokens_cached: 0, tokens_out: 0 };

describe('bridge 路由', () => {
  it('调用方断开记 client_abort，不记 network', async () => {
    const ac = new AbortController();
    ac.abort();
    const provider: LLMProvider = {
      name: 'mock',
      async chat(req) {
        if (req.signal.aborted) throw new UpstreamError('timeout', 'upstream timeout');
        return { content: 'no', usage: ZERO };
      },
      async *stream() {
        throw new Error('unused');
      },
      async embed() {
        throw new Error('unused');
      },
    };
    const log = new InMemoryLogWriter();
    const gw = new LLMGateway({
      provider,
      config: new ConfigProvider(new StaticConfigSource({}), 0),
      log,
      env: {},
      sleep: async () => {},
    });
    const error = await gw.chat({ scene: 'qa', messages: msgs, signal: ac.signal }).catch((e) => e);
    expect(error).toBeInstanceOf(LLMError);
    expect(log.rows.map((row) => row.error)).toEqual(['client_abort']);
  });

  it('C-06 bridge 忽略 29 秒超时和页面断开，失败不重试', async () => {
    const ac = new AbortController();
    let calls = 0;
    let seenKey = '';
    let providerSawAbort = true;
    const provider: LLMProvider = {
      name: 'bridge',
      async chat(req) {
        calls += 1;
        seenKey = req.idempotency_key ?? '';
        ac.abort();
        await new Promise((resolve) => setTimeout(resolve, 40));
        providerSawAbort = req.signal.aborted;
        if (calls === 1) return { content: 'late-answer', usage: ZERO };
        throw new UpstreamError('5xx', 'again');
      },
      async *stream(req) {
        const res = await this.chat(req);
        yield { type: 'delta', text: res.content };
        yield { type: 'done', usage: res.usage };
      },
      async embed() {
        throw new Error('unused');
      },
    };
    const log = new InMemoryLogWriter();
    const gw = new LLMGateway({
      provider,
      config: new ConfigProvider(new StaticConfigSource({ llm_max_retries: 2 }), 0),
      log,
      env: {},
      sleep: async () => {},
      timeoutMsOverride: 29_000,
    });
    const chunks = [];
    for await (const chunk of gw.stream({
      scene: 'chat',
      messages: msgs,
      signal: ac.signal,
      idempotency_key: 'msg-1',
    })) {
      chunks.push(chunk);
    }
    expect(calls).toBe(1);
    expect(seenKey).toBe('msg-1');
    expect(providerSawAbort).toBe(false);
    expect(chunks[0]).toMatchObject({ type: 'delta', text: 'late-answer' });
    expect(log.rows.some((row) => row.error === 'network')).toBe(false);
    expect(log.rows.at(-1)).toMatchObject({ ok: true, error: null });
    const failing: LLMProvider = {
      name: 'bridge',
      async chat() {
        calls += 1;
        throw new UpstreamError('5xx', 'bridge failed');
      },
      async *stream() {
        throw new Error('unused');
      },
      async embed() {
        throw new Error('unused');
      },
    };
    const again = new LLMGateway({
      provider: failing,
      config: new ConfigProvider(new StaticConfigSource({ llm_max_retries: 2 }), 0),
      log: new InMemoryLogWriter(),
      env: {},
      sleep: async () => {},
    });
    const before = calls;
    await expect(again.chat({ scene: 'chat', messages: msgs })).rejects.toMatchObject({
      code: 'AI_UPSTREAM_ERROR',
    });
    expect(calls - before).toBe(1);
  });

  it('PR-2 M2 bridge 页面先断开、作业后来真失败时记上游原因，不记 client_abort', async () => {
    const page = new AbortController();
    page.abort();
    const failing: LLMProvider = {
      name: 'bridge',
      async chat() {
        throw new UpstreamError('5xx', 'bridge failed');
      },
      async *stream() {
        throw new Error('unused');
      },
      async embed() {
        throw new Error('unused');
      },
    };
    const log = new InMemoryLogWriter();
    const gw = new LLMGateway({
      provider: failing,
      config: new ConfigProvider(new StaticConfigSource({}), 0),
      log,
      env: {},
      sleep: async () => {},
    });
    await expect(
      gw.chat({ scene: 'chat', messages: msgs, signal: page.signal }),
    ).rejects.toMatchObject({ code: 'AI_UPSTREAM_ERROR' });
    expect(log.rows.map((row) => row.error)).toEqual(['5xx']);
    const stop = new AbortController();
    stop.abort();
    const stopped = new InMemoryLogWriter();
    const gw2 = new LLMGateway({
      provider: failing,
      config: new ConfigProvider(new StaticConfigSource({}), 0),
      log: stopped,
      env: {},
      sleep: async () => {},
    });
    await gw2.chat({ scene: 'chat', messages: msgs, userStop: stop.signal }).catch(() => {});
    expect(stopped.rows.map((row) => row.error)).toEqual(['client_abort']);
  });
});
