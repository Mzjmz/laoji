import { testHooksActive, type Env } from '../testConfig/env.js';
import type { SearchHitRow } from './repo/types.js';

/** MOCK_RETRIEVAL_SCORE 覆盖后的混合分 / 向量分。缺的一项表示不覆盖。 */
export interface RetrievalScoreOverride {
  hybrid?: number;
  vector?: number;
}

type ScoreName = 'hybrid' | 'vector';

/** 含端点的 0–1。拒绝科学计数法、正号和缺整数部分的小数。 */
function unitInterval(raw: string): number | null {
  if (!/^(?:0(?:\.\d+)?|1(?:\.0+)?)$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 && n <= 1 ? n : null;
}

/**
 * 解析 MOCK_RETRIEVAL_SCORE（如 hybrid=0.34,vector=0.46）。
 * 只认 hybrid 与 vector，可以只给一项。名字、数字或重复项非法时整串忽略。
 * 对齐 MOCK_LLM_FAULT / X-Test-Now：testHooksActive 未开时返回 null。
 */
export function retrievalScoreFromEnv(env: Env = process.env): RetrievalScoreOverride | null {
  if (!testHooksActive(env)) return null;
  const raw = env['MOCK_RETRIEVAL_SCORE'];
  if (!raw || !raw.trim()) return null;
  const out: RetrievalScoreOverride = {};
  const seen = new Set<ScoreName>();
  for (const part of raw.split(',')) {
    const piece = part.trim();
    if (!piece) continue;
    const eq = piece.indexOf('=');
    if (eq <= 0) return null;
    const name = piece.slice(0, eq).trim();
    const value = piece.slice(eq + 1).trim();
    if (name !== 'hybrid' && name !== 'vector') return null;
    if (seen.has(name)) return null;
    const n = unitInterval(value);
    if (n == null) return null;
    seen.add(name);
    out[name] = n;
  }
  return seen.size ? out : null;
}

/**
 * 钩子打开时，把每条命中的 score（混合分）和 vec_score（向量分）换成给定值。
 * 没给出的一项保持原值。钩子关闭、未设置或整串非法时原样返回。
 */
export function applyRetrievalScore(
  hits: readonly SearchHitRow[],
  env: Env = process.env,
): SearchHitRow[] {
  if (!testHooksActive(env)) return hits as SearchHitRow[];
  const override = retrievalScoreFromEnv(env);
  if (!override) return hits as SearchHitRow[];
  return hits.map((hit) => ({
    ...hit,
    score: override.hybrid ?? hit.score,
    vec_score: override.vector ?? hit.vec_score,
  }));
}
