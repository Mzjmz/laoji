/**
 * LLMGateway 用 MockProvider 把一次 chat、一次 embed 写入本地 llm_call_log。
 * 没有本机 URL 时 gate() 跳过，不连接远程库。只删除本次用户的日志行。不出网。
 * 不测 payload-pii-audit。
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { beforeAll, describe, expect, it } from 'vitest';
import { server } from '@/mocks/node';
import {
  calcCost,
  calcEmbedCost,
  ConfigProvider,
  LLMGateway,
  MockProvider,
  scrubCallRow,
  StaticConfigSource,
  type EmbeddingModelId,
  type GatewayConfig,
  type LlmCallLogRow,
  type LlmCallLogWriter,
  type Usage,
} from '@/server/llm';
import { gate, serviceClient, signIn, type LocalDb } from './local';

const opened = gate();

const CHAT_USAGE: Usage = { tokens_in: 1000, tokens_cached: 200, tokens_out: 400 };
const EMBED_USAGE: Usage = { tokens_in: 800, tokens_cached: 0, tokens_out: 0 };
const ZERO: Usage = { tokens_in: 0, tokens_cached: 0, tokens_out: 0 };
const CHAT_TEXT = 'llm-log-chat-probe';
const EMBED_TEXT = 'llm-log-embed-probe';
const MESSAGES = [{ role: 'user' as const, content: CHAT_TEXT }];

type LogRow = {
  user_id: string | null;
  scene: string;
  model: string;
  reasoning: string | null;
  tokens_in: number;
  tokens_cached: number;
  tokens_out: number;
  cost_usd: number | string | null;
  latency_ms: number | null;
  ok: boolean;
  error: string | null;
  attempt: number;
  counted: boolean;
  step: number | null;
};

function usd(value: unknown): number {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  if (!Number.isFinite(n)) throw new Error('cost');
  return Math.round(n * 1e6) / 1e6;
}

function raise(op: string, code: string | undefined): never {
  throw new Error(`${op} ${code ?? 'failed'}`);
}

/** 列与 ServiceLogWriter 相同。error 只接受网关传入的类别。 */
function dbLog(admin: SupabaseClient): LlmCallLogWriter {
  return {
    async write(input: LlmCallLogRow) {
      const row = scrubCallRow(input);
      const inserted = await admin.from('llm_call_log').insert({
        user_id: row.user_id,
        job_card_id: row.job_card_id,
        attempt: row.attempt,
        scene: row.scene,
        model: row.model,
        reasoning: row.reasoning,
        tokens_in: row.tokens_in,
        tokens_cached: row.tokens_cached,
        tokens_out: row.tokens_out,
        cost_usd: row.cost_usd,
        latency_ms: row.latency_ms,
        ok: row.ok,
        step: row.step,
        counted: row.counted,
        redacted_count: row.redacted_count,
        error: row.error,
      });
      if (inserted.error) raise('llm_call_log', inserted.error.code);
    },
    async todaySpendUsd() {
      return 0;
    },
  };
}

/** 价格来自真库 price_table。关掉熔断并把重试设为 0，这样一次调用只落一行。 */
function gateway(admin: SupabaseClient, raw: Record<string, unknown>, provider: MockProvider) {
  return new LLMGateway({
    provider,
    embedProvider: provider,
    config: new ConfigProvider(new StaticConfigSource(raw), 0),
    log: dbLog(admin),
    sleep: async () => {},
    env: {},
  });
}

async function rawConfig(admin: SupabaseClient): Promise<Record<string, unknown>> {
  const read = await admin.from('system_config').select('key,value');
  if (read.error) raise('system_config', read.error.code);
  const raw: Record<string, unknown> = {};
  for (const row of (read.data ?? []) as { key?: unknown; value?: unknown }[]) {
    if (typeof row.key === 'string') raw[row.key] = row.value;
  }
  raw.circuit_enabled = false;
  raw.llm_max_retries = 0;
  return raw;
}

async function rowsOf(admin: SupabaseClient, userId: string): Promise<LogRow[]> {
  const read = await admin
    .from('llm_call_log')
    .select(
      'user_id,scene,model,reasoning,tokens_in,tokens_cached,tokens_out,cost_usd,latency_ms,ok,error,attempt,counted,step',
    )
    .eq('user_id', userId)
    .order('id', { ascending: true });
  if (read.error) raise('llm_call_log read', read.error.code);
  return (read.data ?? []) as LogRow[];
}

function usageOf(row: LogRow): Usage {
  return {
    tokens_in: row.tokens_in,
    tokens_cached: row.tokens_cached,
    tokens_out: row.tokens_out,
  };
}

function anonClient(db: LocalDb): SupabaseClient {
  return createClient(db.url, db.anon, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

async function withUser(
  db: LocalDb,
  fn: (ctx: {
    admin: SupabaseClient;
    userId: string;
    client: SupabaseClient;
    cfg: GatewayConfig;
    raw: Record<string, unknown>;
  }) => Promise<void>,
) {
  const admin = serviceClient(db);
  const user = await signIn(db, admin, 'llmlog');
  try {
    const raw = await rawConfig(admin);
    const cfg = await new ConfigProvider(new StaticConfigSource(raw), 0).get();
    await fn({ admin, userId: user.id, client: user.client, cfg, raw });
  } finally {
    await admin.from('llm_call_log').delete().eq('user_id', user.id);
    await admin.auth.admin.deleteUser(user.id);
  }
}

describe('llm_call_log 真库', () => {
  if (!opened.db) {
    it.skip(opened.skip, () => {});
    return;
  }
  const db: LocalDb = opened.db;
  beforeAll(() => {
    server.close();
  });

  it('chat 与 embed 各写一行，tokens 与 calcCost 一致', async () => {
    await withUser(db, async ({ admin, userId, cfg, raw }) => {
      expect(cfg.max_retries).toBe(0);
      expect(cfg.circuit_enabled).toBe(false);
      const provider = new MockProvider({ usage: CHAT_USAGE });
      const embedder = new MockProvider({ usage: EMBED_USAGE });
      const gw = new LLMGateway({
        provider,
        embedProvider: embedder,
        config: new ConfigProvider(new StaticConfigSource(raw), 0),
        log: dbLog(admin),
        sleep: async () => {},
        env: {},
      });
      const chat = await gw.chat({ scene: 'chat', messages: MESSAGES, user_id: userId });
      const embed = await gw.embed([EMBED_TEXT], 'embedding', { user_id: userId });
      expect(provider.calls).toHaveLength(1);
      expect(embedder.embedCalls).toHaveLength(1);
      expect(provider.calls[0]?.messages.map((message) => message.content)).toEqual([CHAT_TEXT]);
      expect(embedder.embedCalls[0]?.texts).toEqual([EMBED_TEXT]);
      expect(chat.usage).toEqual(CHAT_USAGE);
      expect(embed.usage).toEqual(EMBED_USAGE);
      expect(chat.cost_usd).toBe(calcCost(chat.model, chat.usage, cfg.prices));
      expect(embed.cost_usd).toBe(calcEmbedCost(embed.model, embed.usage, cfg.embed_prices));

      const rows = await rowsOf(admin, userId);
      expect(rows).toHaveLength(2);
      const [chatRow, embedRow] = rows;
      if (!chatRow || !embedRow) throw new Error('rows');
      expect(chatRow).toMatchObject({
        user_id: userId,
        scene: 'chat',
        model: chat.model,
        reasoning: 'low',
        tokens_in: CHAT_USAGE.tokens_in,
        tokens_cached: CHAT_USAGE.tokens_cached,
        tokens_out: CHAT_USAGE.tokens_out,
        ok: true,
        error: null,
        attempt: 1,
        counted: false,
        step: null,
      });
      expect(chatRow.latency_ms).toBeGreaterThanOrEqual(0);
      expect(usd(chatRow.cost_usd)).toBe(usd(calcCost(chat.model, usageOf(chatRow), cfg.prices)));
      expect(embedRow).toMatchObject({
        user_id: userId,
        scene: 'embedding',
        model: embed.model,
        reasoning: null,
        tokens_in: EMBED_USAGE.tokens_in,
        tokens_cached: EMBED_USAGE.tokens_cached,
        tokens_out: EMBED_USAGE.tokens_out,
        ok: true,
        error: null,
        attempt: 1,
        counted: false,
        step: null,
      });
      expect(embedRow.latency_ms).toBeGreaterThanOrEqual(0);
      expect(usd(embedRow.cost_usd)).toBe(
        usd(calcEmbedCost(embed.model, usageOf(embedRow), cfg.embed_prices)),
      );
      const stored = JSON.stringify(rows);
      expect(stored.includes(CHAT_TEXT)).toBe(false);
      expect(stored.includes(EMBED_TEXT)).toBe(false);
    });
  }, 30_000);

  it('失败的 chat 与 embed 各写一行并带上错误类别', async () => {
    await withUser(db, async ({ admin, userId, cfg, raw }) => {
      const provider = new MockProvider({ faults: ['5xx'], usage: CHAT_USAGE });
      const embedder = new MockProvider({ faults: ['5xx'], usage: EMBED_USAGE });
      const gw = new LLMGateway({
        provider,
        embedProvider: embedder,
        config: new ConfigProvider(new StaticConfigSource(raw), 0),
        log: dbLog(admin),
        sleep: async () => {},
        env: {},
      });
      await expect(
        gw.chat({ scene: 'chat', messages: MESSAGES, user_id: userId }),
      ).rejects.toMatchObject({ name: 'LLMError', code: 'AI_UPSTREAM_ERROR' });
      await expect(gw.embed([EMBED_TEXT], 'embedding', { user_id: userId })).rejects.toMatchObject({
        name: 'LLMError',
        code: 'AI_UPSTREAM_ERROR',
      });
      expect(provider.calls).toHaveLength(1);
      expect(embedder.embedCalls).toHaveLength(1);

      const rows = await rowsOf(admin, userId);
      expect(rows).toHaveLength(2);
      const [chatRow, embedRow] = rows;
      if (!chatRow || !embedRow) throw new Error('rows');
      expect(chatRow).toMatchObject({
        user_id: userId,
        scene: 'chat',
        model: cfg.routes.chat.model,
        reasoning: 'low',
        ...ZERO,
        ok: false,
        error: '5xx',
        attempt: 1,
        counted: false,
        step: null,
      });
      expect(usd(chatRow.cost_usd)).toBe(usd(calcCost(chatRow.model, ZERO, cfg.prices)));
      expect(embedRow).toMatchObject({
        user_id: userId,
        scene: 'embedding',
        model: cfg.embed_routes.embedding.model,
        reasoning: null,
        ...ZERO,
        ok: false,
        error: '5xx',
        attempt: 1,
        counted: false,
        step: null,
      });
      expect(usd(embedRow.cost_usd)).toBe(
        usd(calcEmbedCost(embedRow.model as EmbeddingModelId, ZERO, cfg.embed_prices)),
      );
      const stored = JSON.stringify(rows);
      expect(stored.includes(CHAT_TEXT)).toBe(false);
      expect(stored.includes(EMBED_TEXT)).toBe(false);
      expect(stored.includes('mock 500')).toBe(false);
    });
  }, 30_000);

  it('anon 与普通用户 JWT 读 llm_call_log 被拒绝', async () => {
    await withUser(db, async ({ admin, userId, client, raw }) => {
      const who = await client.auth.getUser();
      expect(who.data.user?.id).toBe(userId);
      const gw = gateway(admin, raw, new MockProvider({ usage: CHAT_USAGE }));
      await gw.chat({ scene: 'chat', messages: MESSAGES, user_id: userId });
      const rows = await rowsOf(admin, userId);
      expect(rows).toHaveLength(1);

      const anon = anonClient(db);
      const hiddenAnon = await anon.from('llm_call_log').select('id').eq('user_id', userId);
      const hiddenUser = await client.from('llm_call_log').select('id').eq('user_id', userId);
      expect(hiddenAnon.error?.code).toBe('42501');
      expect(hiddenUser.error?.code).toBe('42501');
      expect(hiddenAnon.data ?? []).toEqual([]);
      expect(hiddenUser.data ?? []).toEqual([]);
      expect(await rowsOf(admin, userId)).toHaveLength(1);
    });
  }, 30_000);
});
