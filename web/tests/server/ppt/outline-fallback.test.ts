import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GET, PATCH } from '@/app/api/v1/ppt/projects/[projectId]/route';
import { POST as outline } from '@/app/api/v1/ppt/projects/[projectId]/outline/route';
import { POST as create } from '@/app/api/v1/ppt/projects/route';
import { setDeps } from '@/server/kb/context';
import type { Llm } from '@/server/kb/llm';
import { ConfigProvider, StaticConfigSource } from '@/server/llm/config';
import { LLMGateway } from '@/server/llm/gateway';
import { InMemoryLogWriter } from '@/server/llm/log';
import { XaiProvider } from '@/server/llm/providers';
import {
  UpstreamError,
  type LLMProvider,
  type ProviderRequest,
  type StreamChunk,
} from '@/server/llm/types';
import { setPptDb, PptDb } from '@/server/ppt/projects';
import { UID, clock } from '../kb/helpers';
import { call, installMemDeps, TOKEN } from '../kb/route-helpers';

/**
 * 大纲生成的 ctx.llm 接到 LLMGateway。上游在 grok-4.7 上超时或返回坏 JSON，
 * 网关按现有 planAttempts 降到 grok-4.3。本文件不修改 planAttempts。
 */
const DATE = '2026-10-28';
const PAGES = 3;
const st = installMemDeps();

type Mode = 'fallback-ok' | 'all-timeout' | 'bad-json';

class OutlineMockProvider implements LLMProvider {
  readonly name = 'mock-llm';
  calls: ProviderRequest[] = [];
  mode: Mode = 'fallback-ok';

  async chat(req: ProviderRequest) {
    this.calls.push(req);
    if (req.model === 'grok-4.7') {
      if (this.mode === 'bad-json') return { content: '{not json', usage: zero() };
      return hang(req.signal);
    }
    if (this.mode === 'all-timeout') return hang(req.signal);
    return { content: JSON.stringify(fallbackPages()), usage: zero() };
  }

  async *stream(): AsyncIterable<StreamChunk> {
    throw new Error('unused');
  }

  async embed(): Promise<never> {
    throw new Error('unused');
  }
}

interface Rig {
  provider: OutlineMockProvider;
  log: InMemoryLogWriter;
}

let rig: Rig;

function zero() {
  return { tokens_in: 1, tokens_cached: 0, tokens_out: 1 };
}

function hang(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    const onAbort = () => reject(new UpstreamError('timeout', 'mock timeout'));
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  });
}

function fallbackPages() {
  return Array.from({ length: PAGES }, (_, i) => ({
    title: `降级${i + 1}`,
    points: ['要点甲', '要点乙'],
  }));
}

const oldOutline = [
  { title: '旧大纲甲', points: ['保留一', '保留二'] },
  { title: '旧大纲乙', points: ['保留一', '保留二'] },
  { title: '旧大纲丙', points: ['保留一', '保留二'] },
];

function mount(): Rig {
  const provider = new OutlineMockProvider();
  const log = new InMemoryLogWriter();
  const gw = new LLMGateway({
    provider,
    config: new ConfigProvider(new StaticConfigSource({}), 0),
    log,
    env: {},
    sleep: async () => {},
    timeoutMsOverride: 40,
  });
  const llm: Llm = {
    chat: (req) => gw.chat(req),
    async *stream() {
      throw new Error('unused');
    },
  };
  setDeps({
    repo: st.repo,
    clock,
    embedder: st.embedder,
    llm,
    tokens: { verify: async (t) => (t === TOKEN ? UID : null) },
    rateLimit: async ({ key }) => {
      st.keys.push(key);
      return st.limited.has(key) ? { ok: false, retryAfterSec: 7 } : { ok: true, retryAfterSec: 0 };
    },
  });
  return { provider, log };
}

beforeEach(() => {
  setPptDb(new PptDb());
  rig = mount();
});
afterEach(() => setPptDb(null));

const gen = (id: string) => call(outline, 'POST', { params: { projectId: id } });
const modelsOf = (calls: ProviderRequest[]) => calls.map((c) => c.model);

async function qa() {
  const row = (await st.repo.getQuotaUsage(UID, DATE)).find((r) => r.key === 'qa_daily');
  return { used: row?.used ?? 0, reserved: row?.reserved ?? 0 };
}

async function projectWithOldOutline() {
  const conv = await st.repo.insertConversation({
    user_id: UID,
    type: 'reading',
    title: null,
    use_kb: false,
    space_scope: { mode: 'all' },
    book_title: '虚构书稿',
    book_author: null,
  });
  const created = await call(create, 'POST', { body: { conversation_id: conv.id } });
  expect(created.status).toBe(201);
  const id = String(created.body?.id);
  expect(
    (
      await call(PATCH, 'PATCH', {
        params: { projectId: id },
        body: { scope: { focus_chapters: ['第1章'], pages: PAGES } },
      })
    ).status,
  ).toBe(200);
  expect(
    (await call(PATCH, 'PATCH', { params: { projectId: id }, body: { outline: oldOutline } })).body
      ?.outline,
  ).toEqual(oldOutline);
  return id;
}

async function reasoningEfforts(calls: ProviderRequest[]) {
  const efforts: unknown[] = [];
  for (const req of calls) {
    let body = '';
    const fetchImpl: typeof fetch = async (_url, init) => {
      body = typeof init?.body === 'string' ? init.body : '';
      return new Response('no', { status: 503 });
    };
    const provider = new XaiProvider('sk-fictional', 'https://example.invalid/v1', fetchImpl);
    await provider.chat(req).catch(() => undefined);
    efforts.push(JSON.parse(body).reasoning_effort);
  }
  return efforts;
}

describe('PPT 大纲降级', () => {
  it('AC-12-6/AC-16-7: grok-4.7 超时后降级 grok-4.3 一次，成功只计 1 次，两次请求 reasoning_effort=low', async () => {
    const id = await projectWithOldOutline();
    rig.provider.mode = 'fallback-ok';
    const res = await gen(id);
    const calls = rig.provider.calls;
    expect(res.status).toBe(200);
    expect(modelsOf(calls)).toEqual(['grok-4.7', 'grok-4.3']);
    expect(calls.map((c) => c.reasoning)).toEqual(['low', 'low']);
    expect(calls.map((c) => c.max_tokens)).toEqual([4000, 4000]);
    expect(await reasoningEfforts(calls)).toEqual(['low', 'low']);
    expect(rig.log.rows.map((row) => [row.model, row.ok, row.reasoning, row.attempt])).toEqual([
      ['grok-4.7', false, 'low', 1],
      ['grok-4.3', true, 'low', 2],
    ]);
    expect(rig.log.rows.filter((row) => row.ok)).toHaveLength(1);
    expect(res.body?.outline).toEqual(fallbackPages());
    expect(res.body).toMatchObject({ step: 'outline', stale_flags: {}, error: null });
    expect(await qa()).toEqual({ used: 1, reserved: 0 });
  });

  it('AC-12-6: 4.3 也失败则整体失败，hold.release，旧大纲保留，之后可重试', async () => {
    const id = await projectWithOldOutline();
    rig.provider.mode = 'all-timeout';
    const failed = await gen(id);
    const failedCalls = rig.provider.calls.slice();
    // planAttempts 不改。max_retries=2 时 4.3 失败后再退避一次，所以用尽是 4.7、4.3、4.3。
    expect(modelsOf(failedCalls)).toEqual(['grok-4.7', 'grok-4.3', 'grok-4.3']);
    expect(failedCalls.slice(0, 2).map((c) => c.model)).toEqual(['grok-4.7', 'grok-4.3']);
    expect(await reasoningEfforts(failedCalls)).toEqual(['low', 'low', 'low']);
    expect(rig.log.rows.map((row) => row.reasoning)).toEqual(['low', 'low', 'low']);
    expect(rig.log.rows.every((row) => row.ok === false && row.counted === false)).toBe(true);
    expect(failed.status).toBe(504);
    expect(failed.body).toMatchObject({ code: 'AI_TIMEOUT', message: '模型响应超时，请重试' });
    expect(await qa()).toEqual({ used: 0, reserved: 0 });
    const kept = await call(GET, 'GET', { params: { projectId: id } });
    expect(kept.body).toMatchObject({
      step: 'scope',
      status: 'draft',
      error: null,
      outline: oldOutline,
    });

    const from = rig.provider.calls.length;
    const logged = rig.log.rows.length;
    rig.provider.mode = 'fallback-ok';
    const again = await gen(id);
    expect(again.status).toBe(200);
    expect(modelsOf(rig.provider.calls.slice(from))).toEqual(['grok-4.7', 'grok-4.3']);
    expect(await reasoningEfforts(rig.provider.calls.slice(from))).toEqual(['low', 'low']);
    expect(rig.log.rows.slice(logged).map((row) => [row.model, row.ok, row.reasoning])).toEqual([
      ['grok-4.7', false, 'low'],
      ['grok-4.3', true, 'low'],
    ]);
    expect(again.body?.outline).toEqual(fallbackPages());
    expect(await qa()).toEqual({ used: 1, reserved: 0 });
  });

  it('AC-16-7: grok-4.7 结构不合法时仍只降级一次，序列为 [grok-4.7, grok-4.3]，reasoning_effort=low', async () => {
    const id = await projectWithOldOutline();
    rig.provider.mode = 'bad-json';
    const res = await gen(id);
    const calls = rig.provider.calls;
    expect(res.status).toBe(200);
    expect(modelsOf(calls)).toEqual(['grok-4.7', 'grok-4.3']);
    expect(await reasoningEfforts(calls)).toEqual(['low', 'low']);
    expect(rig.log.rows.map((row) => [row.model, row.ok, row.error, row.reasoning])).toEqual([
      ['grok-4.7', false, 'malformed', 'low'],
      ['grok-4.3', true, null, 'low'],
    ]);
    expect(res.body?.outline).toEqual(fallbackPages());
    expect(await qa()).toEqual({ used: 1, reserved: 0 });
  });
});
