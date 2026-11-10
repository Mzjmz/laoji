import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BRIDGE_TOTAL_LIMIT_MS,
  type BridgeEnqueue,
  type BridgeJob,
  type BridgeStatus,
} from '@/server/bridge/repo';
import { ConfigProvider, StaticConfigSource } from '@/server/llm/config';
import { LLMGateway } from '@/server/llm/gateway';
import { InMemoryLogWriter } from '@/server/llm/log';
import { BridgeProvider, bridgeKind, type BridgeChatRepo } from '@/server/llm/providers/bridge';
import {
  UpstreamError,
  type ChatScene,
  type LLMProvider,
  type ProviderRequest,
  type StreamChunk,
  type Usage,
} from '@/server/llm/types';

const USAGE: Usage = { tokens_in: 3, tokens_cached: 1, tokens_out: 2 };
const INITIAL = {
  succeed: 'succeeded',
  running: 'running',
  fail: 'failed',
  stay: 'queued',
  cancelled: 'cancelled',
} as const;
function call(over: Partial<ProviderRequest> & Record<string, unknown> = {}): ProviderRequest {
  return {
    model: 'grok-4.3',
    reasoning: 'low',
    messages: [{ role: 'user', content: 'hello' }],
    max_tokens: 16,
    scene: 'organize',
    signal: new AbortController().signal,
    ...over,
  } as ProviderRequest;
}
function row(input: BridgeEnqueue, status: BridgeStatus, n: number): BridgeJob {
  return {
    id: `job-${n}`,
    idempotency_key: input.idempotency_key,
    kind: input.kind,
    status,
    payload_redacted: input.payload_redacted,
    result: status === 'succeeded' ? { content: 'pong', usage: USAGE } : null,
    error: status === 'failed' ? 'timeout' : null,
  } as BridgeJob;
}
function mem(mode: keyof typeof INITIAL) {
  const rows = new Map<string, { job: BridgeJob; polls: number }>();
  const cancelled: string[] = [];
  const repo: BridgeChatRepo = {
    async enqueue(input) {
      const slot = rows.get(input.idempotency_key);
      if (slot) {
        slot.polls += 1;
        if (mode === 'running' && slot.polls >= 2) {
          slot.job.status = 'succeeded';
          slot.job.result = { content: 'pong', usage: USAGE };
        }
        return slot.job;
      }
      const job = row(input, INITIAL[mode], rows.size + 1);
      rows.set(input.idempotency_key, { job, polls: 0 });
      return job;
    },
    async cancel(id) {
      const slot = [...rows.values()].find((item) => item.job.id === id);
      if (!slot || (slot.job.status !== 'queued' && slot.job.status !== 'running')) return null;
      slot.job.status = 'cancelled';
      cancelled.push(id);
      return slot.job;
    },
  };
  return { repo, rows, cancelled };
}
function clock(waits?: number[]) {
  return async (ms: number) => {
    waits?.push(ms);
    await vi.advanceTimersByTimeAsync(ms);
  };
}
function miss(p: Promise<unknown>) {
  return p.then(
    () => null,
    (error: unknown) => error,
  );
}
function gw(provider: LLMProvider, raw: Record<string, unknown> = {}) {
  return new LLMGateway({
    provider,
    config: new ConfigProvider(new StaticConfigSource(raw), 0),
    log: new InMemoryLogWriter(),
    env: {},
  });
}
/** 累计等待达到 afterMs 后把仍开放的行改成成功。 */
function succeedAfter(afterMs: number) {
  const waits: number[] = [];
  const box = mem('stay');
  const enqueue = box.repo.enqueue.bind(box.repo);
  box.repo.enqueue = async (input) => {
    const job = await enqueue(input);
    const waited = waits.reduce((sum, ms) => sum + ms, 0);
    if (waited >= afterMs && (job.status === 'queued' || job.status === 'running')) {
      job.status = 'succeeded';
      job.result = { content: 'pong', usage: USAGE };
    }
    return job;
  };
  return { waits, box, provider: new BridgeProvider({ repo: box.repo, sleep: clock(waits) }) };
}
function kinds(scenes: ChatScene[]) {
  return scenes.map(bridgeKind);
}
afterEach(() => vi.useRealTimers());

describe('BridgeProvider', () => {
  it('成功：scene 映射 kind，stream 一个 delta，embed 不入队', async () => {
    expect(kinds(['job_analyze', 'job_match', 'job_plan', 'job_questions'])).toEqual([
      'jobprep',
      'jobprep',
      'jobprep',
      'jobprep',
    ]);
    expect(kinds(['ppt_outline', 'ppt_content', 'organize'])).toEqual(['ppt', 'ppt', 'organize']);
    expect(kinds(['qa', 'chat', 'reading', 'title'])).toEqual(['qa', 'chat', null, null]);
    const box = mem('succeed');
    const provider = new BridgeProvider({ repo: box.repo });
    expect(await provider.chat(call({ scene: 'job_analyze', idempotency_key: 'j' }))).toEqual({
      content: 'pong',
      usage: USAGE,
    });
    await provider.chat(call({ scene: 'ppt_outline', idempotency_key: 'p' }));
    await provider.chat(call({ scene: 'organize', idempotency_key: 'o' }));
    expect(['j', 'p', 'o'].map((key) => box.rows.get(key)?.job.kind)).toEqual([
      'jobprep',
      'ppt',
      'organize',
    ]);
    const chunks: StreamChunk[] = [];
    for await (const c of provider.stream(call({ scene: 'ppt_content', idempotency_key: 's' })))
      chunks.push(c);
    expect(chunks).toEqual([
      { type: 'delta', text: 'pong' },
      { type: 'done', usage: USAGE },
    ]);
    await expect(
      provider.embed({
        model: 'xai:v1@1024',
        texts: ['a'],
        dimensions: 1024,
        signal: new AbortController().signal,
        scene: 'embedding',
      }),
    ).rejects.toMatchObject({ kind: '4xx', message: 'embedding_not_supported' });
    expect(box.rows.size).toBe(4);
  });
  it('running 轮询后再成功', async () => {
    vi.useFakeTimers();
    const waits: number[] = [];
    const box = mem('running');
    await expect(
      new BridgeProvider({ repo: box.repo, sleep: clock(waits) }).chat(call({ scene: 'job_plan' })),
    ).resolves.toEqual({ content: 'pong', usage: USAGE });
    expect(waits).toEqual([5_000, 6_000]);
    expect(box.cancelled).toEqual([]);
  });
  it('行状态 failed 按 5xx，即使 error 是 timeout', async () => {
    const box = mem('fail');
    await expect(new BridgeProvider({ repo: box.repo }).chat(call())).rejects.toMatchObject({
      kind: '5xx',
      message: 'bridge failed',
    });
    expect(box.cancelled).toEqual([]);
    expect([...box.rows.values()][0]?.job.error).toBe('timeout');
  });
  it('15 分钟到点 cancel，退避从 5 秒加到 15 秒封顶', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const waits: number[] = [];
    const box = mem('stay');
    const error = await miss(
      new BridgeProvider({ repo: box.repo, sleep: clock(waits) }).chat(
        call({ idempotency_key: 'wait', scene: 'ppt_content' }),
      ),
    );
    expect(error).toMatchObject({ kind: 'timeout', message: 'upstream timeout' });
    expect(box.rows.get('wait')?.job.status).toBe('cancelled');
    const capAt = waits.findIndex((ms) => ms === 15_000);
    expect(waits.slice(0, capAt)).toEqual([5, 6, 7, 8, 9, 10, 11, 12, 13, 14].map((n) => n * 1000));
    expect(waits.slice(capAt, -1).every((ms) => ms === 15_000)).toBe(true);
    expect(waits.reduce((sum, ms) => sum + ms, 0)).toBe(BRIDGE_TOTAL_LIMIT_MS);
  });
  it('请求 timeout_ms 为 60 秒也不在总时限前取消', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const waits: number[] = [];
    const box = mem('stay');
    const error = await miss(
      new BridgeProvider({ repo: box.repo, sleep: clock(waits) }).chat(
        call({ timeout_ms: 60_000, idempotency_key: 'scene' }),
      ),
    );
    expect(error).toMatchObject({ kind: 'timeout', message: 'upstream timeout' });
    expect(box.rows.get('scene')?.job.status).toBe('cancelled');
    expect(waits.reduce((sum, ms) => sum + ms, 0)).toBe(BRIDGE_TOTAL_LIMIT_MS);
  });
  it('网关桥接跨过场景 60 秒仍成功，其它提供方仍按场景超时', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const qa = { scene: 'qa' as const, messages: [{ role: 'user' as const, content: 'hello' }] };
    for (const mode of ['chat', 'stream'] as const) {
      const late = succeedAfter(60_000);
      const gateway = gw(late.provider, { llm_max_retries: 0 });
      if (mode === 'chat') {
        await expect(gateway.chat(qa)).resolves.toMatchObject({ content: 'pong' });
      } else {
        const chunks: StreamChunk[] = [];
        for await (const chunk of gateway.stream(qa)) chunks.push(chunk);
        expect(chunks[0]).toEqual({ type: 'delta', text: 'pong' });
      }
      const waited = late.waits.reduce((sum, ms) => sum + ms, 0);
      expect(late.box.cancelled).toEqual([]);
      expect(waited).toBeGreaterThan(60_000);
      expect(waited).toBeLessThan(BRIDGE_TOTAL_LIMIT_MS);
    }
    let attempts = 0;
    const slow: LLMProvider = {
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
    const pending = gw(slow, { llm_max_retries: 0 })
      .chat(qa)
      .catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await pending).toMatchObject({ code: 'AI_TIMEOUT' });
    expect(attempts).toBe(1);
  });
  it('场景 timeout 和 deadline 不取消；超过 29 秒的已领取任务仍返回回答', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const cancelled: string[] = [];
    const repo: BridgeChatRepo = {
      async enqueue(input) {
        const status = Date.now() >= 35_000 ? 'succeeded' : 'running';
        return {
          id: 'job-slow',
          idempotency_key: input.idempotency_key,
          kind: input.kind,
          status,
          payload_redacted: input.payload_redacted,
          result: status === 'succeeded' ? { content: 'slow-ok', usage: USAGE } : null,
          error: null,
          attempts: 1,
          claimed_by: 'w',
        } as BridgeJob;
      },
      async cancel(id) {
        cancelled.push(id);
        return null;
      },
    };
    const answer = await new BridgeProvider({
      repo,
      sleep: async (ms) => {
        await vi.advanceTimersByTimeAsync(ms);
      },
    }).chat(
      call({
        scene: 'chat',
        idempotency_key: 'slow',
        timeout_ms: 29_000,
        deadlineAt: 29_000,
      }),
    );
    expect(answer).toEqual({ content: 'slow-ok', usage: USAGE });
    expect(cancelled).toEqual([]);
    expect(Date.now()).toBeGreaterThanOrEqual(35_000);
  });
  it('显式 stop 信号取消仍在跑的任务', async () => {
    vi.useFakeTimers();
    const ac = new AbortController();
    const box = mem('stay');
    const error = await miss(
      new BridgeProvider({
        repo: box.repo,
        sleep: async () => {
          ac.abort();
        },
      }).chat(call({ signal: ac.signal, idempotency_key: 'stop', scene: 'chat' })),
    );
    expect(error).toMatchObject({ kind: 'timeout', message: 'user stop' });
    expect(box.cancelled).toEqual(['job-1']);
  });
  it('重复幂等键复用已有任务，不插入第二行', async () => {
    const box = mem('succeed');
    const provider = new BridgeProvider({ repo: box.repo });
    const first = await provider.chat(call({ idempotency_key: 'same', scene: 'job_match' }));
    const second = await provider.chat(
      call({ idempotency_key: 'same', messages: [{ role: 'user', content: 'other' }] }),
    );
    expect(second).toEqual(first);
    expect(box.rows.size).toBe(1);
    expect(box.rows.get('same')?.job.kind).toBe('jobprep');
  });
  it('手机、邮箱、身份证不入队，reading 与 title 仍不支持', async () => {
    let calls = 0;
    const deny: BridgeChatRepo = {
      async enqueue() {
        calls += 1;
        throw new Error('enqueued');
      },
      async cancel() {
        return null;
      },
    };
    const provider = new BridgeProvider({ repo: deny });
    for (const content of ['13800138000', 'a@b.com', '310115199506121234']) {
      const error = await miss(provider.chat(call({ messages: [{ role: 'user', content }] })));
      expect(error).toMatchObject({ kind: '4xx', message: 'bridge_payload_rejected' });
      expect(String(error)).not.toContain(content);
    }
    for (const scene of ['reading', 'title'] as const) {
      await expect(provider.chat(call({ scene }))).rejects.toMatchObject({
        kind: '4xx',
        message: 'bridge_scene_unsupported',
      });
    }
    expect(calls).toBe(0);
  });
  it('qa 与 chat 入队且不带 json_schema，纯文本结果可用', async () => {
    const jobs: BridgeJob[] = [];
    const repo: BridgeChatRepo = {
      async enqueue(input) {
        const job = { ...row(input, 'succeeded', jobs.length + 1), result: '合成结果，只验证接线' };
        jobs.push(job);
        return job;
      },
      async cancel() {
        return null;
      },
    };
    const provider = new BridgeProvider({ repo });
    const schema = { name: 'MustNotStore', schema: { type: 'object' } };
    const qa = await provider.chat(
      call({ scene: 'qa', idempotency_key: 'qa-1', json_schema: schema }),
    );
    const chat = await provider.chat(
      call({ scene: 'chat', idempotency_key: 'chat-1', json_schema: schema }),
    );
    await provider.chat(call({ scene: 'organize', idempotency_key: 'org-1', json_schema: schema }));
    const plain = {
      content: '合成结果，只验证接线',
      usage: { tokens_in: 0, tokens_cached: 0, tokens_out: 0 },
    };
    expect(qa).toEqual(plain);
    expect(chat).toEqual(plain);
    expect(jobs.map((job) => job.kind)).toEqual(['qa', 'chat', 'organize']);
    expect(jobs[0]?.payload_redacted).toEqual({
      scene: 'qa',
      model: 'grok-4.3',
      reasoning: 'low',
      messages: [{ role: 'user', content: 'hello' }],
      max_tokens: 16,
    });
    expect(jobs[1]?.payload_redacted).not.toHaveProperty('json_schema');
    expect(jobs[2]?.payload_redacted).toMatchObject({ json_schema: schema });
  });
  it('别人取消后的行按用户停止，不按总时限超时', async () => {
    const box = mem('cancelled');
    const error = await miss(new BridgeProvider({ repo: box.repo }).chat(call({ scene: 'chat' })));
    expect(error).toMatchObject({ kind: 'timeout', message: 'user stop' });
    expect(box.cancelled).toEqual([]);
  });
});

describe('取消键', () => {
  const hello = { messages: [{ role: 'user' as const, content: 'hello' }] };
  function named(name: string, chat: LLMProvider['chat']): LLMProvider {
    return {
      name,
      chat,
      async embed() {
        throw new Error('unused');
      },
      async *stream() {
        throw new Error('unused');
      },
    };
  }

  it('bridge 补用户前缀，已有键和不属于 bridge 的调用不改', async () => {
    const seen: string[] = [];
    const gateway = gw(
      named('bridge', async (req) => {
        seen.push(req.idempotency_key ?? '');
        return { content: 'ok', usage: USAGE };
      }),
    );
    await gateway.chat({ scene: 'job_match', user_id: 'u1', job_card_id: 'c1', step: 2, ...hello });
    await gateway.chat({ scene: 'chat', user_id: 'u1', idempotency_key: 'msg-1', ...hello });
    await gateway.chat({ scene: 'organize', user_id: 'u1', ...hello });
    expect(seen[0]).toMatch(/^u:u1:c:c1:s:2:/);
    expect(seen[1]).toBe('msg-1');
    expect(seen[2]).toMatch(/^u:u1:k:organize:/);
    const plain: string[] = [];
    await gw(
      named('other', async (req) => {
        plain.push(req.idempotency_key ?? '');
        return { content: 'ok', usage: USAGE };
      }),
    ).chat({ scene: 'job_match', user_id: 'u1', job_card_id: 'c1', ...hello });
    expect(plain).toEqual(['']);
  });

  it('用户停止保留原文，普通超时仍是 model timeout', async () => {
    const stop = named('bridge', async () => {
      throw new UpstreamError('timeout', 'user stop');
    });
    const slow = named('bridge', async () => {
      throw new UpstreamError('timeout', 'upstream timeout');
    });
    expect(await miss(gw(stop).chat({ scene: 'chat', ...hello }))).toMatchObject({
      code: 'AI_TIMEOUT',
      message: 'user stop',
    });
    expect(await miss(gw(slow).chat({ scene: 'chat', ...hello }))).toMatchObject({
      code: 'AI_TIMEOUT',
      message: 'model timeout',
    });
  });
});
