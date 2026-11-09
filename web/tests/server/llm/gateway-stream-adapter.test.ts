import { describe, expect, it } from 'vitest';
import { MockEmbedder } from '@/server/kb/embed';
import { GatewayChatLlm } from '@/server/kb/llm-gateway';
import {
  UNPASSED_ENTRY_ID,
  citationsFromMarkers,
  citeCandidatesFrom,
} from '@/server/kb/llm-gateway-stream';
import type { LlmStreamChunk } from '@/server/kb/llm';
import { MemoryRepo } from '@/server/kb/repo/memory';
import { createConversation } from '@/server/kb/services/conversations';
import { createEntry } from '@/server/kb/services/entries';
import { sendMessage } from '@/server/kb/services/messages';
import { createCategory, createSpace } from '@/server/kb/services/spaces';
import { ConfigProvider, StaticConfigSource } from '@/server/llm/config';
import { LLMGateway, type GatewayRequest } from '@/server/llm/gateway';
import { InMemoryLogWriter } from '@/server/llm/log';
import {
  UpstreamError,
  type LLMProvider,
  type ProviderRequest,
  type StreamChunk,
  type Usage,
} from '@/server/llm/types';
import { OTHER, UID, memCtx } from '../kb/helpers';

const USAGE: Usage = { tokens_in: 3, tokens_cached: 1, tokens_out: 2 };
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
type Step = { type: 'delta'; text: string } | { type: 'done' } | { type: 'throw' };
type Ctx = ReturnType<typeof memCtx>;
const deltas = (text: string): Step[] => [{ type: 'delta', text }, { type: 'done' }];

function req(content: string, ids: string[] = []): GatewayRequest {
  const rows = ids.map((id, i) => `${id}\t第${i + 1}篇`).join('\n');
  const system = ids.length ? `你是老己。\nCITE_CANDIDATES:\n${rows}` : '你是老己。';
  return {
    scene: 'qa',
    user_id: UID,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content },
    ],
  };
}
function fake(run: (request: ProviderRequest) => AsyncIterable<StreamChunk>) {
  const calls: ProviderRequest[] = [];
  const provider: LLMProvider & { calls: ProviderRequest[] } = {
    name: 'fake',
    calls,
    chat: async () => Promise.reject(new Error('unused')),
    embed: async () => Promise.reject(new Error('unused')),
    async *stream(request) {
      calls.push(request);
      yield* run(request);
    },
  };
  return provider;
}
function scripted(steps: Step[], pauseAfterFirstMs = 0) {
  return fake(async function* () {
    let paused = false;
    for (const step of steps) {
      if (step.type === 'throw') throw new UpstreamError('5xx', 'boom');
      if (step.type === 'delta') yield { type: 'delta', text: step.text };
      else yield { type: 'done', usage: USAGE };
      if (!paused && pauseAfterFirstMs) {
        paused = true;
        await new Promise((r) => setTimeout(r, pauseAfterFirstMs));
      }
    }
  });
}
function hang() {
  return fake(async function* (request) {
    await new Promise<never>((_, reject) => {
      const fail = () => reject(new UpstreamError('timeout', 'aborted'));
      if (request.signal.aborted) fail();
      else request.signal.addEventListener('abort', fail, { once: true });
    });
  });
}
function wire(provider: LLMProvider, cfg: Record<string, unknown> = {}, timeout = 1000) {
  const log = new InMemoryLogWriter();
  const gw = new LLMGateway({
    provider,
    config: new ConfigProvider(new StaticConfigSource(cfg), 0),
    log,
    env: {},
    sleep: async () => {},
    ...(timeout < 0 ? {} : { timeoutMsOverride: timeout }),
  });
  return { llm: new GatewayChatLlm(gw), log };
}
async function take(src: AsyncIterable<LlmStreamChunk>) {
  const chunks: LlmStreamChunk[] = [];
  try {
    for await (const chunk of src) chunks.push(chunk);
    return { chunks, error: null as unknown };
  } catch (error) {
    return { chunks, error };
  }
}
function eventsOf(text: string) {
  return [...text.matchAll(/event: (.*)\ndata: (.*)/g)].map((m) => ({
    event: m[1],
    data: JSON.parse(m[2] ?? '{}') as Record<string, unknown>,
  }));
}
let spaces = 0;
async function seed(ctx: Ctx, title: string) {
  spaces += 1;
  const space = await createSpace(ctx, { name: `空间${spaces}` });
  const category = await createCategory(ctx, space.id, { name: '分类' });
  return createEntry(ctx, { title, category_id: category.id, status: 'active', content_md: '' });
}
function used(repo: MemoryRepo) {
  return repo.usage.get(`${UID}:2026-10-28`)?.find((row) => row.key === 'qa_daily')?.used ?? 0;
}
async function ask(ctx: Ctx, convId: string, content: string) {
  const res = await sendMessage(ctx, convId, { content });
  return { text: res.text, ev: eventsOf(await res.text()) };
}
function assistant(repo: MemoryRepo, convId: string) {
  return repo.messages.find((m) => m.conversation_id === convId && m.role === 'assistant');
}

describe('gateway stream 适配器', () => {
  it('AC-08-1 AC-08-6 增量按到达顺序透传，[n] 按候选顺序对应条目', async () => {
    const provider = scripted([
      { type: 'delta', text: '先看[2]，' },
      { type: 'delta', text: '再看[1]。' },
      { type: 'done' },
    ]);
    const { llm, log } = wire(provider);
    const got = await take(llm.stream(req('问', [A, B])));
    const texts = got.chunks.map((c) => (c.type === 'delta' ? c.text : 'done'));
    expect(got.error).toBeNull();
    expect(texts).toEqual(['先看[2]，', '再看[1]。', 'done']);
    expect(got.chunks.at(-1)).toMatchObject({ usage: USAGE, model: 'grok-4.3' });
    expect(got.chunks.at(-1)).toMatchObject({ citations: [{ entry_id: A }, { entry_id: B }] });
    expect(provider.calls).toHaveLength(1);
    expect(log.rows[0]).toMatchObject({ ok: true, scene: 'qa' });
    expect(JSON.stringify(log.rows)).not.toMatch(/XAI_API_KEY|Bearer /);
  });

  it('没有候选时引用为空；越界编号不指向已传入的条目', () => {
    const candidates = citeCandidatesFrom(req('问', [A, B]));
    expect(candidates.map((c) => c.entry_id)).toEqual([A, B]);
    expect(citationsFromMarkers('见[1]。', [])).toEqual([]);
    expect(citationsFromMarkers('没有编号', candidates)).toEqual([]);
    expect(citationsFromMarkers('见[2]。', candidates)).toEqual([{ entry_id: B }]);
    const outOfRange = [{ entry_id: A }, { entry_id: UNPASSED_ENTRY_ID }];
    expect(citationsFromMarkers('见[1]和[3]。', candidates)).toEqual(outOfRange);
    expect(citationsFromMarkers(`uuid ${B} [1]`, candidates)).toEqual([{ entry_id: A }]);
  });

  it('AC-08-6 AC-08-9 AC-10-2 合法 [n] 通过既有校验，越界 cite_invalid，未开知识库不降级', async () => {
    const repo = new MemoryRepo();
    const embedder = new MockEmbedder();
    const foreign = await seed(memCtx(repo, OTHER, embedder), '别人的笔记');
    const provider = scripted([
      { type: 'delta', text: `甲[1] ${foreign.id}，` },
      { type: 'delta', text: '乙[2]。' },
      { type: 'done' },
    ]);
    const ctx = memCtx(repo, UID, embedder, wire(provider).llm);
    const mine = [await seed(ctx, '检索词'), await seed(ctx, '检索词')];
    const conv = await createConversation(ctx, { type: 'qa', use_kb: true });
    const ev = (await ask(ctx, conv.id, '检索词')).ev;
    const messages = provider.calls[0]?.messages ?? [];
    const passed = citeCandidatesFrom({ scene: 'qa', messages }).map((c) => c.entry_id);
    expect(ev.map((e) => e.event)).toEqual(['delta', 'delta', 'citations', 'done']);
    expect(new Set(passed)).toEqual(new Set(mine.map((e) => e.id)));
    expect(ev.find((e) => e.event === 'citations')?.data.citations).toEqual(
      passed.map((entry_id) => ({ entry_id, title: '检索词', snippet: '检索词' })),
    );
    expect(JSON.stringify(ev.find((e) => e.event === 'citations'))).not.toContain(foreign.id);
    expect(ev.at(-1)?.data).toMatchObject({ no_kb_hit: false });

    const bad = memCtx(repo, UID, embedder, wire(scripted(deltas('越界[9]。'))).llm);
    const badConv = await createConversation(bad, { type: 'qa', use_kb: true });
    const rejected = await ask(bad, badConv.id, '检索词');
    expect(rejected.ev.map((e) => e.event)).toEqual(['delta', 'done']);
    expect(rejected.text).not.toContain('cite_invalid');
    const saved = assistant(repo, badConv.id);
    expect(saved).toMatchObject({ status: 'ok', citations: [], no_kb_hit: true });
    const invalid = repo.events.some(
      (e) => e.name === 'qa_answer' && e.props.status === 'cite_invalid',
    );
    expect(invalid).toBe(true);

    const off = memCtx(repo, UID, embedder, wire(scripted(deltas('见[1]。'))).llm);
    const offConv = await createConversation(off, { type: 'chat', use_kb: false });
    const plain = await ask(off, offConv.id, '随便问');
    expect(plain.ev.at(-1)?.data).toMatchObject({ no_kb_hit: false });
    expect(assistant(repo, offConv.id)).toMatchObject({ citations: [], no_kb_hit: false });

    const emptyRepo = new MemoryRepo();
    const empty = memCtx(emptyRepo, UID, embedder, wire(scripted(deltas('见[1]。'))).llm);
    const emptyConv = await createConversation(empty, { type: 'qa', use_kb: true });
    const miss = await ask(empty, emptyConv.id, '库里没有');
    expect(miss.ev.at(-1)?.data).toMatchObject({ no_kb_hit: true });
    expect(emptyRepo.events.some((e) => e.name === 'cite_invalid')).toBe(false);
  });

  it('AC-08-4 首个 delta 之后出错不再重试，消息标 interrupted', async () => {
    const provider = scripted([
      { type: 'delta', text: '甲' },
      { type: 'delta', text: '乙' },
      { type: 'throw' },
    ]);
    const { llm, log } = wire(provider);
    const repo = new MemoryRepo();
    const ctx = memCtx(repo, UID, new MockEmbedder(), llm);
    const conv = await createConversation(ctx, { type: 'qa', use_kb: false });
    const ev = (await ask(ctx, conv.id, '问到一半')).ev;
    expect(ev.map((e) => e.data.text ?? e.data.code)).toEqual(['甲', '乙', 'AI_UPSTREAM_ERROR']);
    expect(assistant(repo, conv.id)).toMatchObject({ status: 'interrupted', content: '甲乙' });
    expect(provider.calls).toHaveLength(1);
    expect(log.rows[0]).toMatchObject({ error: 'interrupted:5xx', counted: false });
    expect(used(repo)).toBe(0);
  });

  it('首字超时用该场景的 timeout_ms，出字之后同一时限不再截断', async () => {
    const cfg = { llm_timeout_ms: { qa: 5000, reading: 40 }, llm_max_retries: 0 };
    const timed = wire(hang(), cfg, -1);
    const started = Date.now();
    const hung = await take(
      timed.llm.stream({ scene: 'reading', messages: [{ role: 'user', content: '笔记' }] }),
    );
    expect(Date.now() - started).toBeLessThan(2000);
    expect(hung.chunks).toEqual([]);
    expect(hung.error).toMatchObject({ code: 'AI_TIMEOUT' });
    expect(timed.log.rows[0]).toMatchObject({ scene: 'reading', error: 'timeout' });
    const repo = new MemoryRepo();
    const ctx = memCtx(repo, UID, new MockEmbedder(), timed.llm);
    const conv = await createConversation(ctx, { type: 'reading', book_title: '虚构书' });
    await expect(sendMessage(ctx, conv.id, { content: '还没出字' })).rejects.toMatchObject({
      code: 'AI_TIMEOUT',
      status: 504,
    });
    expect(repo.messages.filter((m) => m.role === 'user')).toEqual([
      expect.objectContaining({ content: '还没出字', status: 'ok' }),
    ]);
    expect(repo.messages.filter((m) => m.role === 'assistant')).toHaveLength(0);
    const slowCfg = { llm_timeout_ms: { qa: 30 }, llm_max_retries: 0 };
    const slow = wire(scripted(deltas('已出字'), 80), slowCfg, -1);
    const finished = await take(slow.llm.stream(req('问')));
    expect(finished.error).toBeNull();
    expect(finished.chunks.map((c) => c.type)).toEqual(['delta', 'done']);
  });

  it('AC-10-1 AC-11-2 读书笔记走 gateway.stream，标题截到 30 个码点并计 1 次 qa', async () => {
    const provider = scripted(deltas('已记下'));
    const repo = new MemoryRepo();
    const ctx = memCtx(repo, UID, new MockEmbedder(), wire(provider).llm);
    const note = '记'.repeat(31);
    const spec = { type: 'reading' as const, use_kb: false, book_title: '虚构书' };
    const conv = await createConversation(ctx, spec);
    const ev = (await ask(ctx, conv.id, note)).ev;
    expect(ev.map((e) => e.event)).toEqual(['delta', 'done']);
    expect(provider.calls[0]?.scene).toBe('reading');
    const title = repo.conversations.find((c) => c.id === conv.id)?.title;
    expect(title).toBe([...note].slice(0, 30).join(''));
    expect(used(repo)).toBe(1);
  });
});
