import 'server-only';
import { getServiceClient } from '@/server/db/supabase';
import { TestOverlayConfigSource } from '@/server/testConfig/resolve';
import { getTestConfigStore } from '@/server/testConfig/store';
import { ConfigProvider, type ConfigSource } from './config.js';
import { LLMGateway } from './gateway.js';
import { scrubCallRow, scrubEvent } from './log.js';
import type { EventWriter, LlmCallLogRow, LlmCallLogWriter } from './log.js';
import { resolveProviders } from './registry.js';

const SHANGHAI_OFFSET_MS = 8 * 3600_000;
const SPEND_PAGE = 1000;

/**
 * 上海自然日 0 点对应的 UTC 时刻。与 PgLogWriter.todaySpendUsd 的 date_trunc 一致（无夏令时）。
 */
function shanghaiDayStartIso(now = Date.now()): string {
  const shifted = new Date(now + SHANGHAI_OFFSET_MS);
  const startUtc = Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate());
  return new Date(startUtc - SHANGHAI_OFFSET_MS).toISOString();
}

function dbError(code: string | undefined): Error {
  return new Error(`db error ${code ?? 'unknown'}`);
}

/** service_role 读 system_config。值保持 jsonb 解析结果，不写日志。 */
async function readSystemConfig(): Promise<Record<string, unknown>> {
  const r = await getServiceClient().from('system_config').select('key,value');
  if (r.error) throw dbError(r.error.code);
  const out: Record<string, unknown> = {};
  const rows = (r.data ?? []) as { key?: unknown; value?: unknown }[];
  for (const row of rows) {
    if (typeof row.key === 'string') out[row.key] = row.value;
  }
  return out;
}

/**
 * 正式 system_config，再叠加测试钩子（钩子关闭时原样返回）。
 * 每次读取当前 store，避免单例抓住被替换前的内存存储。
 */
class GatewayConfigSource implements ConfigSource {
  async getAll(): Promise<Record<string, unknown>> {
    const raw = await readSystemConfig();
    const base: ConfigSource = {
      async getAll() {
        return raw;
      },
    };
    return new TestOverlayConfigSource(base, getTestConfigStore()).getAll();
  }
}

/** 列与 PgLogWriter 相同。error 只接受网关传入的类别，不写原文。 */
class ServiceLogWriter implements LlmCallLogWriter {
  async write(input: LlmCallLogRow): Promise<void> {
    const row = scrubCallRow(input);
    const r = await getServiceClient().from('llm_call_log').insert({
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
    if (r.error) throw dbError(r.error.code);
  }

  async todaySpendUsd(): Promise<number> {
    const start = shanghaiDayStartIso();
    let sum = 0;
    for (let from = 0; ; from += SPEND_PAGE) {
      const r = await getServiceClient()
        .from('llm_call_log')
        .select('cost_usd')
        .gte('created_at', start)
        .order('id', { ascending: true })
        .range(from, from + SPEND_PAGE - 1);
      if (r.error) throw dbError(r.error.code);
      const rows = (r.data ?? []) as { cost_usd?: unknown }[];
      for (const row of rows) {
        if (typeof row.cost_usd === 'number' && Number.isFinite(row.cost_usd)) sum += row.cost_usd;
        else if (typeof row.cost_usd === 'string' && row.cost_usd !== '') {
          const n = Number(row.cost_usd);
          if (Number.isFinite(n)) sum += n;
        }
      }
      if (rows.length < SPEND_PAGE) break;
    }
    return sum;
  }
}

class ServiceEventWriter implements EventWriter {
  async write(rawName: string, rawProps: Record<string, unknown>): Promise<void> {
    const { name, props } = scrubEvent(rawName, rawProps);
    const r = await getServiceClient().from('event').insert({ user_id: null, name, props });
    if (r.error) throw dbError(r.error.code);
  }
}

let singleton: LLMGateway | undefined;

/**
 * 进程内唯一 LLMGateway。resolveProviders 默认 xai：生产缺 XAI_API_KEY 时在此抛错，不退回 Mock；
 * dev/test 无密钥，或 LLM_MODE=mock，用 MockProvider。embedProvider 走同一注册表。
 * 密钥只留在 provider 里，不进代码、日志或测试。
 * Q20-02 / Q20-03 复用本单例，不要再 new 一份。
 */
export function getLlmGateway(): LLMGateway {
  if (singleton) return singleton;
  const { chat, embed } = resolveProviders();
  singleton = new LLMGateway({
    provider: chat,
    embedProvider: embed,
    config: new ConfigProvider(new GatewayConfigSource()),
    log: new ServiceLogWriter(),
    events: new ServiceEventWriter(),
  });
  return singleton;
}
