import type { EmbeddingModelId, ModelId, Reasoning, Scene } from './types.js';
export interface LlmCallLogRow {
  user_id: string | null;
  job_card_id: string | null;
  scene: Scene;
  step: 1 | 2 | 3 | null;
  model: ModelId | EmbeddingModelId;
  /** 对话场景为实际发出的 reasoning；向量场景无此参数，写 null。 */
  reasoning: Reasoning | null;
  tokens_in: number;
  tokens_cached: number;
  tokens_out: number;
  cost_usd: number;
  latency_ms: number;
  ok: boolean;
  counted: boolean;
  redacted_count: number;
  attempt: number;
  error: string | null;
}
export interface LlmCallLogWriter {
  write(row: LlmCallLogRow): Promise<void>;
  /** 当日（Asia/Shanghai）总花费，熔断判断用 */
  todaySpendUsd(): Promise<number>;
}
export class InMemoryLogWriter implements LlmCallLogWriter {
  rows: LlmCallLogRow[] = [];
  extraSpend = 0;
  async write(row: LlmCallLogRow) {
    this.rows.push(row);
  }
  async todaySpendUsd() {
    return this.extraSpend + this.rows.reduce((s, r) => s + r.cost_usd, 0);
  }
}
/** 最小 SQL 执行接口（pg Pool.query / postgres.js 均可适配）。 */
export interface SqlExecutor {
  query(sql: string, params: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
}
/**
 * Supabase/pg 实现（桩）：需 service_role 连接。job_card_id、attempt 列由迁移 0008 新增。
 * error 只写错误类别，绝不写原文。
 */
export class PgLogWriter implements LlmCallLogWriter {
  constructor(private db: SqlExecutor) {}
  async write(r: LlmCallLogRow) {
    await this.db.query(
      `insert into llm_call_log (user_id, job_card_id, attempt, scene, model, reasoning, tokens_in, tokens_cached, tokens_out, cost_usd, latency_ms, ok, step, counted, redacted_count, error)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
      [
        r.user_id,
        r.job_card_id,
        r.attempt,
        r.scene,
        r.model,
        r.reasoning,
        r.tokens_in,
        r.tokens_cached,
        r.tokens_out,
        r.cost_usd,
        r.latency_ms,
        r.ok,
        r.step,
        r.counted,
        r.redacted_count,
        r.error,
      ],
    );
  }
  async todaySpendUsd() {
    const { rows } = await this.db.query(
      `select coalesce(sum(cost_usd),0)::float8 as s from llm_call_log
       where created_at >= (date_trunc('day', now() at time zone 'Asia/Shanghai') at time zone 'Asia/Shanghai')`,
      [],
    );
    return Number(rows[0]?.['s'] ?? 0);
  }
}

/** event 表写入（熔断事件等）。props 不得含原文/PII。 */
export interface EventWriter {
  write(name: string, props: Record<string, unknown>): Promise<void>;
}
export class InMemoryEventWriter implements EventWriter {
  rows: { name: string; props: Record<string, unknown> }[] = [];
  async write(name: string, props: Record<string, unknown>) {
    this.rows.push({ name, props });
  }
}
export class PgEventWriter implements EventWriter {
  constructor(private db: SqlExecutor) {}
  async write(name: string, props: Record<string, unknown>) {
    await this.db.query('insert into event (user_id, name, props) values (null, $1, $2::jsonb)', [
      name,
      JSON.stringify(props),
    ]);
  }
}
