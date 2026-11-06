import { maskPiiPlaceholders } from '@/server/resume/redact';
import type { Ctx } from './context';
import type { EntryRow } from './repo/types';

/** L3 内部向量接口。L1 网关稍后提供同签名的 embed(texts, scene: 'embedding')。 */
export interface Embedder {
  model: string;
  embed(texts: string[], scene: 'embedding'): Promise<number[][]>;
}

const DIM = 1024;

function hash32(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** 同文本同向量：整段哈希扩成 1024 维再单位化（不同文本近正交）。 */
function embedDeterministic(text: string): number[] {
  const v = new Array<number>(DIM);
  let s = hash32(text) || 1;
  let norm = 0;
  for (let i = 0; i < DIM; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    v[i] = (s / 4294967295) * 2 - 1;
    norm += v[i] * v[i];
  }
  norm = Math.sqrt(norm) || 1;
  for (let i = 0; i < DIM; i++) v[i] /= norm;
  return v;
}

/** 确定性 mock。fail 时抛错，模拟上游不可用。calls 只记次数。 */
export class MockEmbedder implements Embedder {
  model: string;
  fail: boolean;
  calls = 0;
  lastTexts: string[] = [];

  constructor(o?: { model?: string; fail?: boolean }) {
    this.model = o?.model ?? 'xai:v1@1024';
    this.fail = o?.fail ?? false;
  }

  async embed(texts: string[], scene: 'embedding'): Promise<number[][]> {
    void scene;
    this.calls += 1;
    this.lastTexts = texts;
    if (this.fail) throw new Error('embed unavailable');
    return texts.map(embedDeterministic);
  }
}

function entryEmbedText(e: Pick<EntryRow, 'title' | 'question' | 'content_md'>): string {
  return [e.title, e.question ?? '', e.content_md ?? ''].filter((p) => p !== '').join('\n');
}

/** 连续失败达到此次数才置 failed（AC-G-12）。未满则保持 pending。 */
export const EMBED_FAIL_LIMIT = 3;

/** 每日补跑入选：未删除，且仍是 pending 或 failed。done 与已删除不选。 */
export function selectForDailyReembed(entries: readonly EntryRow[]): EntryRow[] {
  return entries.filter(
    (e) =>
      e.deleted_at == null && (e.embedding_status === 'pending' || e.embedding_status === 'failed'),
  );
}

/**
 * 写 entry_embedding（model 取 embedder.model）。成功 done。
 * 失败：embedding_retry +1，未满 3 次保持 pending，第 3 次起 failed。不抛出。
 */
export async function writeEntryEmbedding(ctx: Ctx, entry: EntryRow): Promise<EntryRow> {
  const chunk_text = entryEmbedText(entry);
  try {
    // chunk_text 落库仍是原文。向量只看占位后的副本。
    const [embedding] = await ctx.embedder.embed([maskPiiPlaceholders(chunk_text)], 'embedding');
    if (!embedding?.length) throw new Error('empty embedding');
    await ctx.repo.upsertEmbedding({
      entry_id: entry.id,
      chunk_index: 0,
      user_id: entry.user_id,
      space_id: entry.space_id,
      chunk_text,
      model: ctx.embedder.model,
      embedding,
    });
    return (await ctx.repo.setEmbeddingStatus(ctx.userId, entry.id, 'done')) ?? entry;
  } catch {
    return markEmbeddingFailure(ctx, entry);
  }
}

async function markEmbeddingFailure(ctx: Ctx, entry: EntryRow): Promise<EntryRow> {
  const prev = (await ctx.repo.getEmbeddingRetry(ctx.userId, entry.id).catch(() => 0)) ?? 0;
  const status = prev + 1 >= EMBED_FAIL_LIMIT ? 'failed' : 'pending';
  const saved = await ctx.repo
    .setEmbeddingStatus(ctx.userId, entry.id, status, 1)
    .catch(() => null);
  return saved ?? { ...entry, embedding_status: status };
}
