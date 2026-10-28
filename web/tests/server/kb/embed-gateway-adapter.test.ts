import { describe, expect, it } from 'vitest';
import { getDeps, registerDepsFactory, setDeps } from '@/server/kb/context';
import { writeEntryEmbedding } from '@/server/kb/embed';
import { GatewayEmbedder } from '@/server/kb/embed-gateway';
import { GatewayChatLlm } from '@/server/kb/llm-gateway';
import { MemoryRepo } from '@/server/kb/repo/memory';
import { createEntry } from '@/server/kb/services/entries';
import { search } from '@/server/kb/services/search';
import { createCategory, createSpace } from '@/server/kb/services/spaces';
import {
  DEFAULT_EMBED_ROUTES,
  EMBEDDING_DIM,
  embeddingUpstream,
  ConfigProvider,
  StaticConfigSource,
} from '@/server/llm/config';
import { LLMGateway } from '@/server/llm/gateway';
import { getLlmGateway } from '@/server/llm/instance';
import { InMemoryEventWriter, InMemoryLogWriter } from '@/server/llm/log';
import { MockProvider, providerFromEnv, type MockOptions } from '@/server/llm/providers';
import {
  LLMError,
  UpstreamError,
  type EmbedProviderRequest,
  type EmbedProviderResult,
  type LLMProvider,
} from '@/server/llm/types';
import { UID, memCtx } from './helpers';

const PASSAGE = '数据倾斜会让单个 reducer 过慢';

class FailProvider extends MockProvider {
  down = false;

  async embed(req: EmbedProviderRequest): Promise<EmbedProviderResult> {
    if (this.down) {
      this.embedCalls.push(req);
      throw new UpstreamError('5xx', 'mock 500');
    }
    return super.embed(req);
  }
}

function harness(provider: LLMProvider = new MockProvider(), cfg: Record<string, unknown> = {}) {
  const log = new InMemoryLogWriter();
  const events = new InMemoryEventWriter();
  const gw = new LLMGateway({
    provider,
    config: new ConfigProvider(new StaticConfigSource(cfg), 0),
    log,
    events,
    env: {},
    sleep: async () => {},
    timeoutMsOverride: 1_000,
  });
  return { embedder: new GatewayEmbedder(gw), log, events, provider };
}

function harnessFail(opts?: MockOptions) {
  const provider = new FailProvider(opts);
  return { ...harness(provider), provider };
}

async function spaceWith(embedder: GatewayEmbedder, spaceName: string, title: string) {
  const ctx = memCtx(new MemoryRepo(), UID, embedder);
  const space = await createSpace(ctx, { name: spaceName });
  const cat = await createCategory(ctx, space.id, { name: '索引分类' });
  const entry = await createEntry(ctx, {
    title,
    category_id: cat.id,
    status: 'active',
    content_md: PASSAGE,
  });
  return { ctx, space, entry };
}

describe('GatewayEmbedder', () => {
  it('model 取 embed_routes.embedding，embed 把 texts 交给网关并返回 1024 维', async () => {
    expect(DEFAULT_EMBED_ROUTES.embedding.model).toBe('xai:v1@1024');
    expect(DEFAULT_EMBED_ROUTES.embedding.dimensions).toBe(EMBEDDING_DIM);
    expect(embeddingUpstream('xai:v1@1024')).toEqual({ model: 'v1', dimensions: 1024 });
    const provider = new MockProvider();
    const { embedder, log } = harness(provider);
    expect(embedder.model).toBe('xai:v1@1024');
    const vectors = await embedder.embed([PASSAGE, '另一段虚构笔记'], 'embedding');
    expect(vectors).toHaveLength(2);
    expect(vectors.every((v) => v.length === 1024)).toBe(true);
    expect(provider.embedCalls).toHaveLength(1);
    expect(provider.embedCalls[0]).toMatchObject({
      model: 'xai:v1@1024',
      dimensions: 1024,
      scene: 'embedding',
      texts: [PASSAGE, '另一段虚构笔记'],
    });
    expect(log.rows).toHaveLength(1);
    expect(log.rows[0]).toMatchObject({ scene: 'embedding', model: 'xai:v1@1024', ok: true });
    expect(JSON.stringify(log.rows)).not.toContain(PASSAGE);
    expect(JSON.stringify({ vectors, rows: log.rows })).not.toMatch(/XAI_API_KEY|Bearer /);
    expect(providerFromEnv({ APP_ENV: 'dev' }).name).toBe('mock');
  });

  it('AC-G-12 网关错误计入失败次数，第 3 次 embedding_status=failed', async () => {
    const { embedder, provider } = harnessFail();
    provider.down = true;
    const { ctx, entry } = await spaceWith(embedder, '仓颉空间', '仓颉索引词');
    expect(entry.embedding_status).toBe('pending');
    const first = await ctx.repo.getEntry(ctx.userId, entry.id);
    if (!first) throw new Error('missing entry');
    const second = await writeEntryEmbedding(ctx, first);
    expect(second.embedding_status).toBe('pending');
    expect(ctx.repo.embeddingRetry.get(first.id)).toBe(2);
    const third = await writeEntryEmbedding(ctx, second);
    expect(third.embedding_status).toBe('failed');
    expect(ctx.repo.embeddingRetry.get(first.id)).toBe(3);
    expect(ctx.repo.embeddings).toHaveLength(0);
    expect(provider.embedCalls.length).toBeGreaterThanOrEqual(3);
    await expect(embedder.embed(['再试一次'], 'embedding')).rejects.toBeInstanceOf(LLMError);
  });

  it('维度不是 1024 时不写入短向量，并记一次失败', async () => {
    const provider = new MockProvider({ embedDim: 8 });
    const { embedder, log } = harness(provider);
    const { ctx, entry } = await spaceWith(embedder, '维度空间', '维度词');
    expect(entry.embedding_status).toBe('pending');
    expect(ctx.repo.embeddingRetry.get(entry.id)).toBe(1);
    expect(ctx.repo.embeddings).toHaveLength(0);
    expect(provider.embedCalls.every((call) => call.dimensions === 1024)).toBe(true);
    expect(log.rows.map((row) => row.ok)).toEqual([false, false, false]);
    expect(JSON.stringify(log.rows)).not.toContain('维度词');
  });

  it('AC-07-1 搜索「数据倾斜」结果出现并带高亮', async () => {
    const { embedder } = harness();
    const { ctx, entry } = await spaceWith(embedder, '数仓空间', '数据倾斜');
    expect(ctx.repo.embeddings[0]).toMatchObject({ model: 'xai:v1@1024' });
    expect(ctx.repo.embeddings[0]?.embedding).toHaveLength(1024);
    const hit = await search(ctx, { query: '数据倾斜' });
    expect(hit).toMatchObject({ degraded: false, mode_used: 'hybrid', total: 1 });
    expect(hit.items.map((item) => item.entry.id)).toEqual([entry.id]);
    expect(hit.items[0]?.highlights.some((h) => h.includes('<mark>数据倾斜</mark>'))).toBe(true);
  });

  it('AC-07-4 筛选空间 A：只带 space_ids=[A]，结果只来自 A', async () => {
    const { embedder } = harness();
    const ctx = memCtx(new MemoryRepo(), UID, embedder);
    const spaceA = await createSpace(ctx, { name: '空间A' });
    const spaceB = await createSpace(ctx, { name: '空间B' });
    const catA = await createCategory(ctx, spaceA.id, { name: '分类A' });
    const catB = await createCategory(ctx, spaceB.id, { name: '分类B' });
    const entryA = await createEntry(ctx, {
      title: '过滤词甲',
      category_id: catA.id,
      status: 'active',
    });
    await createEntry(ctx, { title: '过滤词乙', category_id: catB.id, status: 'active' });
    const filtered = await search(ctx, { query: '过滤词', space_ids: [spaceA.id] });
    expect(filtered.degraded).toBe(false);
    expect(filtered.items.map((item) => item.entry.id)).toEqual([entryA.id]);
    expect(filtered.items.every((item) => item.entry.space_id === spaceA.id)).toBe(true);
  });

  it('AC-07-5 网关不可用时搜索降级为关键词且不报错', async () => {
    const { embedder, provider } = harnessFail();
    const { ctx, entry } = await spaceWith(embedder, '降级空间', '数据倾斜');
    provider.down = true;
    const before = provider.embedCalls.length;
    const degraded = await search(ctx, { query: '数据倾斜' });
    expect(degraded).toMatchObject({ degraded: true, mode_used: 'keyword', total: 1 });
    expect(degraded.items.map((item) => item.entry.id)).toEqual([entry.id]);
    expect(provider.embedCalls.length).toBeGreaterThan(before);
    const calls = provider.embedCalls.length;
    const keyword = await search(ctx, { query: '数据倾斜', mode: 'keyword' });
    expect(keyword).toMatchObject({ degraded: false, mode_used: 'keyword', total: 1 });
    expect(provider.embedCalls.length).toBe(calls);
  });

  it('getLlmGateway 是同一实例，默认注册的 embedder 是 GatewayEmbedder', async () => {
    expect(getLlmGateway()).toBe(getLlmGateway());
    setDeps(null);
    registerDepsFactory(null);
    await import('@/server/kb/deps');
    const env = { ...process.env };
    process.env.SUPABASE_URL = 'http://localhost:54321';
    process.env.SUPABASE_ANON_KEY = 'anon';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'svc';
    try {
      const deps = getDeps();
      expect(deps.embedder).toBeInstanceOf(GatewayEmbedder);
      expect(deps.embedder.model).toBe('xai:v1@1024');
      expect(deps.llm).toBeInstanceOf(GatewayChatLlm);
    } finally {
      process.env = env;
      setDeps(null);
    }
  });
});
