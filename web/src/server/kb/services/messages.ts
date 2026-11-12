import { wrapUser } from '@/lib/chat/api';
import type { GatewayRequest } from '@/server/llm/gateway';
import type { ChatMessage } from '@/server/llm/types';
import { HttpError, invalid, notFound } from '@/server/http/respond';
import { asObject, oneOf, str, uuid } from '@/server/http/validate';
import { maskPiiPlaceholders } from '@/server/resume/redact';
import type { Ctx } from '../context';
import type { LlmStreamChunk } from '../llm';
import { toLlmHttpError } from '../llm';
import type {
  CitationRow,
  ConversationRow,
  EntryRow,
  MessageRow,
  ScopeRow,
  SearchHitRow,
} from '../repo/types';
import { applyRetrievalScore } from '../retrieval-score-hook';
import { emitServerEvent } from './events';
import { QA_RATE, assertRate, holdQuota, qaRateKey } from './quota-hold';

function chars(s: string): number {
  return [...s].length;
}
function contentMax(type: ConversationRow['type']): number {
  return type === 'qa' ? 1000 : 20000;
}

/** 最近 10 个已完成轮。一轮 = user 紧跟 status=ok 的 assistant。 */
const CTX_ROUNDS = 10;

/**
 * 模型上下文里的历史。库里的 system 不占一轮。
 * 中断或失败的助手连同紧挨着的上一条 user 整轮丢掉；没有 ok 回答跟着的 user 也丢掉；retry 成功后那一轮不再出现。
 * 这只决定下一次提示词。库里的消息不删。页面断开后 bridge 仍完成的回答是 status=ok，这一轮会留下。
 * 封顶仍是 20 条，和原先 qa/reading 的窗口一致。
 */
function contextHistory(rows: MessageRow[]): ChatMessage[] {
  const seq = rows.filter((m) => m.role === 'user' || m.role === 'assistant');
  const kept: ChatMessage[] = [];
  for (let i = 0; i < seq.length; i++) {
    const cur = seq[i];
    const next = seq[i + 1];
    // 用户消息先于模型调用入库。只有紧跟 status=ok 的 assistant 才算完整一轮，
    // 否则（失败没留 assistant、后面又是 user、或在末尾）这条 user 不进上下文。
    if (cur.role === 'user' && (next?.role !== 'assistant' || next.status !== 'ok')) {
      if (next?.role === 'assistant') i += 1;
      continue;
    }
    if (cur.role === 'assistant' && cur.status !== 'ok') continue;
    kept.push({ role: cur.role, content: cur.content });
  }
  return kept.slice(-CTX_ROUNDS * 2);
}
function asScope(s: ScopeRow | null | undefined): ScopeRow {
  if (s && (s.mode === 'space' || s.mode === 'categories' || s.mode === 'all')) return s;
  return { mode: 'all' };
}
function inScope(e: EntryRow, scope: ScopeRow): boolean {
  if (scope.mode === 'space') return !!scope.space_id && e.space_id === scope.space_id;
  if (scope.mode === 'categories') return !!scope.category_ids?.includes(e.category_id);
  return true;
}

/** AC-08-6(c)。两条都低于阈值才拒绝；只低一条仍可引用（关键词回退 vec=0 但混合分达标）。 */
const HYBRID_MIN = 0.35;
const VECTOR_MIN = 0.45;

function belowCiteThreshold(h: SearchHitRow): boolean {
  return h.score < HYBRID_MIN && h.vec_score < VECTOR_MIN;
}

/** AC-08-6(b)。[n] 必须落在 1..条数，且每条引用都在正文里出现。 */
function markersMatch(content: string, count: number): boolean {
  const marks = [...content.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1]));
  if (!marks.every((n) => n >= 1 && n <= count)) return false;
  for (let n = 1; n <= count; n++) if (!marks.includes(n)) return false;
  return true;
}

/**
 * 引用必须属于当前用户、active、在会话范围内，snippet 是原文子串，
 * 且 entry_id 在本次可引用的 Top5（已去掉 AC-08-6(c) 的低分命中）。
 * 正文 [n] 必须与这组引用对齐。任一条失败即 cite_invalid：整组丢弃，只记第一条的 entry_id。
 */
function acceptCitations(
  entries: EntryRow[],
  raw: { entry_id: string; snippet?: string }[] | undefined,
  scope: ScopeRow,
  allowedIds: ReadonlySet<string>,
  answer: string,
): { citations: CitationRow[]; invalid: boolean; entry_id?: string; reason?: string } {
  if (!raw?.length) return { citations: [], invalid: false };
  const byId = new Map(entries.map((e) => [e.id, e]));
  const citations: CitationRow[] = [];
  const reject = (entry_id: string, reason: string) => ({
    citations: [] as CitationRow[],
    invalid: true,
    entry_id,
    reason,
  });
  for (const c of raw) {
    if (!allowedIds.has(c.entry_id)) return reject(c.entry_id, 'not_in_candidates');
    const e = byId.get(c.entry_id);
    if (!e || e.status !== 'active' || !inScope(e, scope)) {
      return reject(c.entry_id, 'entry_unavailable');
    }
    const hay = `${e.title}\n${e.question ?? ''}\n${e.content_md ?? ''}`;
    const snippet = c.snippet ?? e.title;
    if (!snippet || !hay.includes(snippet)) return reject(c.entry_id, 'snippet_mismatch');
    citations.push({ entry_id: e.id, title: e.title, snippet });
  }
  if (!markersMatch(answer, citations.length)) return reject(raw[0].entry_id, 'marker_mismatch');
  return { citations, invalid: false };
}

async function retrieve(ctx: Ctx, conv: ConversationRow, content: string): Promise<EntryRow[]> {
  const scope = asScope(conv.space_scope);
  const query = [...content].slice(0, 200).join('');
  let query_vec: number[] | null = null;
  let mode: 'hybrid' | 'keyword' = 'hybrid';
  try {
    // 关键词仍用原文 query。向量只看占位后的副本。
    const [vec] = await ctx.embedder.embed([maskPiiPlaceholders(query)], 'embedding');
    if (!vec?.length) throw new Error('empty embedding');
    query_vec = vec;
  } catch {
    mode = 'keyword';
  }
  const { hits: found } = await ctx.repo.searchEntries(ctx.userId, {
    query,
    mode,
    sort: 'relevance',
    offset: 0,
    limit: 5,
    space_ids: scope.mode === 'space' && scope.space_id ? [scope.space_id] : undefined,
    category_ids: scope.mode === 'categories' ? scope.category_ids : undefined,
    query_vec,
    model: ctx.embedder.model,
  });
  const hits = applyRetrievalScore(found, process.env);
  if (!hits.length) return [];
  const citeable = hits.filter((h) => !belowCiteThreshold(h));
  if (!citeable.length) return [];
  const entries = await ctx.repo.getEntriesByIds(
    ctx.userId,
    citeable.map((h) => h.entry_id),
  );
  const byId = new Map(entries.map((e) => [e.id, e]));
  return citeable.flatMap((h) => {
    const e = byId.get(h.entry_id);
    return e && e.status === 'active' ? [e] : [];
  });
}

function sse(events: { event: string; data: unknown }[]): Response {
  const body = events.map((e) => `event: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`).join('');
  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
    },
  });
}

/** 问答记 qa_ask，对话记 chat_send。读书不记。失败只打日志。 */
async function trackAsk(
  ctx: Ctx,
  conv: ConversationRow,
  answer: { scope: string; citation_count: number; no_kb_hit: boolean; status: string },
): Promise<void> {
  if (conv.type === 'qa') {
    await emitServerEvent(ctx.repo, ctx.userId, 'qa_ask', answer);
    return;
  }
  if (conv.type === 'chat') {
    await emitServerEvent(ctx.repo, ctx.userId, 'chat_send', { use_kb: conv.use_kb });
  }
}

/** POST /conversations/{id}/messages。成功才扣 qa_daily。用户消息在调用模型前落库，GET 能读到；响应仍是原来的 SSE，不加 user 事件。首个 delta 前的模型错误仍返回 HTTP、不扣次，用户消息保留。 */
export async function sendMessage(
  ctx: Ctx,
  conversationId: string,
  body: unknown,
  signal?: AbortSignal,
) {
  const conv = await ctx.repo.getConversation(ctx.userId, uuid(conversationId, 'conversationId'));
  if (!conv) throw notFound();
  const b = asObject(body);
  if (b.content === undefined) throw invalid('content', 'required');
  const content = str(b.content, 'content', { min: 1, max: contentMax(conv.type) });
  const retryOf = b.retry_of === undefined ? undefined : uuid(b.retry_of, 'retry_of');
  if (retryOf) {
    const prev = await ctx.repo.getMessage(ctx.userId, retryOf);
    if (!prev || prev.conversation_id !== conv.id) throw notFound();
    if (prev.role !== 'assistant' || prev.status !== 'interrupted') {
      throw new HttpError('STATE_CONFLICT', '只能重试被中断的回答', { reason: 'not_interrupted' });
    }
  }
  let fileText = '';
  if (b.file_ids !== undefined) {
    if (!Array.isArray(b.file_ids)) throw invalid('file_ids', 'must_be_array');
    if (b.file_ids.length > 5) throw invalid('file_ids', 'max_items_5');
    const ids = [...new Set(b.file_ids.map((x, i) => uuid(x, `file_ids[${i}]`)))];
    const files = await ctx.repo.getUploadTexts(ctx.userId, ids);
    const byId = new Map(files.map((f) => [f.id, f]));
    const parts: string[] = [];
    for (const id of ids) {
      const f = byId.get(id);
      if (!f || f.file_deleted_at) throw notFound();
      if (f.parse_status !== 'done') {
        throw new HttpError('STATE_CONFLICT', '文件还没解析完', {
          reason: 'file_not_ready',
          file_id: id,
        });
      }
      parts.push(f.extracted_text ?? '');
    }
    fileText = parts.map((t, i) => `【附件${i + 1}】\n${t}`).join('\n\n');
  }
  const promptContent = fileText ? `${content}\n\n${fileText}` : content;
  const limits = await ctx.repo.getQuotaLimits(ctx.userId);
  const maxChars = limits.max_input_chars ?? 20000;
  if (chars(promptContent) > maxChars) {
    throw new HttpError('PAYLOAD_TOO_LARGE', '内容过长', { field: 'content', limit: maxChars });
  }
  await assertRate(ctx, qaRateKey(ctx.userId), QA_RATE.limit, QA_RATE.windowSec);
  const hold = await holdQuota(ctx, 'qa_daily');
  let hits: EntryRow[] = [];
  // F08：问答恒检索。对话和读书仍只看 use_kb。引用是否收下仍由下面的 conv.use_kb 决定。
  if (conv.type === 'qa' || conv.use_kb) {
    try {
      hits = await retrieve(ctx, conv, content);
    } catch {
      hits = [];
    }
  }
  const history = contextHistory(await ctx.repo.listMessages(ctx.userId, conv.id));
  const maskTally = { count: 0 };
  const sysLines = ['你是老己，用简洁中文回答。', '若引用知识库，只能使用下面候选条目的 id。'];
  if (hits.length) {
    sysLines.push('引用时只写 [n]。n 从 1 起，按下面候选条目的顺序。不要写出条目 id。');
    sysLines.push('CITE_CANDIDATES:');
    for (const e of hits) {
      const title = maskPiiPlaceholders(e.title.replace(/\t/g, ' '), maskTally);
      sysLines.push(`${e.id}\t${title}`);
    }
  }
  // 手机、邮箱、身份证按 redact.ts 换成占位符后再进 prompt。历史 user 与 assistant 都换。库里的 content 仍是原文。
  const messages: ChatMessage[] = [
    { role: 'system', content: sysLines.join('\n') },
    ...history.map((m) => ({
      role: m.role as 'user' | 'assistant',
      content: maskPiiPlaceholders(m.content, maskTally),
    })),
    { role: 'user', content: wrapUser(maskPiiPlaceholders(promptContent, maskTally)) },
  ];
  // 成功才结算 qa_daily。网关只在 ok 时写下 counted；失败或中断仍是 false，与 release 一致。
  const req: GatewayRequest = {
    scene: conv.type,
    user_id: ctx.userId,
    messages,
    signal,
    redacted_count: maskTally.count,
    counted: true,
  };
  let userSaved = false;
  async function saveUser() {
    if (userSaved) return;
    const current = conv;
    if (!current) throw notFound();
    userSaved = true;
    const row = await ctx.repo.insertMessage({
      conversation_id: current.id,
      user_id: ctx.userId,
      role: 'user',
      content,
      citations: [],
      no_kb_hit: false,
      card_type: null,
      card_payload: null,
      feedback: null,
      model: null,
      tokens_in: 0,
      tokens_out: 0,
      status: 'ok',
    });
    req.idempotency_key = row.id;
    if (!current.title) {
      const title = [...content.trim().replace(/\s+/g, ' ')].slice(0, 30).join('');
      if (title) await ctx.repo.updateConversation(ctx.userId, current.id, { title });
    }
  }
  try {
    await saveUser();
  } catch (e) {
    await hold.release();
    throw e;
  }
  const deltas: string[] = [];
  let done: Extract<LlmStreamChunk, { type: 'done' }> | null = null;
  let started = false;
  try {
    for await (const chunk of ctx.llm.stream(req)) {
      if (chunk.type === 'delta') {
        started = true;
        deltas.push(chunk.text);
      } else {
        done = chunk;
      }
    }
    if (!done) throw new HttpError('AI_UPSTREAM_ERROR', '模型服务出错，请重试');
  } catch (e) {
    if (!started) {
      await hold.release();
      throw toLlmHttpError(e);
    }
    const http = toLlmHttpError(e);
    try {
      await ctx.repo.insertMessage({
        conversation_id: conv.id,
        user_id: ctx.userId,
        role: 'assistant',
        content: deltas.join('') || '…',
        citations: [],
        no_kb_hit: false,
        card_type: null,
        card_payload: null,
        feedback: null,
        model: null,
        tokens_in: 0,
        tokens_out: 0,
        status: 'interrupted',
      });
    } finally {
      await hold.release();
    }
    await trackAsk(ctx, conv, {
      scope: asScope(conv.space_scope).mode,
      citation_count: 0,
      no_kb_hit: false,
      status: 'interrupted',
    });
    return sse([
      ...deltas.map((text) => ({ event: 'delta', data: { text } })),
      { event: 'error', data: { code: http.code, message: http.message } },
    ]);
  }
  if (!done) throw new HttpError('AI_UPSTREAM_ERROR', '模型服务出错，请重试');

  const scope = asScope(conv.space_scope);
  const citedIds = (done.citations ?? []).map((c) => c.entry_id);
  const citedEntries = conv.use_kb ? await ctx.repo.getEntriesByIds(ctx.userId, citedIds) : [];
  const judged = conv.use_kb
    ? acceptCitations(
        citedEntries,
        done.citations,
        scope,
        new Set(hits.map((e) => e.id)),
        deltas.join(''),
      )
    : { citations: [] as CitationRow[], invalid: false, entry_id: undefined, reason: undefined };
  const citations = judged.invalid ? [] : judged.citations;
  const no_kb_hit = conv.use_kb && citations.length === 0;
  try {
    const assistant = await ctx.repo.insertMessage({
      conversation_id: conv.id,
      user_id: ctx.userId,
      role: 'assistant',
      content: deltas.join('') || '…',
      citations,
      no_kb_hit,
      card_type: null,
      card_payload: null,
      feedback: null,
      model: done.model ?? 'grok-4.3',
      tokens_in: done.usage.tokens_in,
      tokens_out: done.usage.tokens_out,
      status: 'ok',
    });
    const quota = await hold.settle();
    await trackAsk(ctx, conv, {
      scope: scope.mode,
      citation_count: citations.length,
      no_kb_hit,
      status: judged.invalid ? 'cite_invalid' : 'ok',
    });
    if (judged.invalid && judged.entry_id && judged.reason) {
      await emitServerEvent(ctx.repo, ctx.userId, 'cite_invalid', {
        message_id: assistant.id,
        entry_id: judged.entry_id,
        reason: judged.reason,
      });
      // AC-08-9：对外 Message.status 仍是 ok。附录 D 另记一条 qa_answer。
      await emitServerEvent(ctx.repo, ctx.userId, 'qa_answer', {
        scope: scope.mode,
        citation_count: citations.length,
        no_kb_hit,
        status: 'cite_invalid',
      });
    }
    const events: { event: string; data: unknown }[] = deltas.map((text) => ({
      event: 'delta',
      data: { text },
    }));
    if (citations.length) events.push({ event: 'citations', data: { citations } });
    events.push({
      event: 'done',
      data: {
        message_id: assistant.id,
        quota_remaining: quota.remaining,
        no_kb_hit,
        warn80: quota.warn80,
      },
    });
    return sse(events);
  } catch (e) {
    await hold.release();
    throw toLlmHttpError(e);
  }
}

/** PUT /messages/{messageId}/feedback */
export async function setFeedback(ctx: Ctx, messageId: string, body: unknown) {
  const id = uuid(messageId, 'messageId');
  const b = asObject(body);
  if (!('feedback' in b)) throw invalid('feedback', 'required');
  const feedback =
    b.feedback === null ? null : oneOf(b.feedback, 'feedback', ['up', 'down'] as const);
  if (!(await ctx.repo.setMessageFeedback(ctx.userId, id, feedback))) throw notFound();
}
