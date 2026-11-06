/**
 * L4：向量化与检索词发 embedder 前占位。chunk_text 与关键词检索仍是原文。
 * 问答历史 assistant 进模型前同样占位。号码都是虚构的。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { clearRateLimitMemory } from '@/server/http/rate-limit';
import { MockEmbedder, type Embedder } from '@/server/kb/embed';
import type { Ctx } from '@/server/kb/context';
import { MockLlm, type Llm } from '@/server/kb/llm';
import { MemoryRepo } from '@/server/kb/repo/memory';
import { createEntry } from '@/server/kb/services/entries';
import { sendMessage } from '@/server/kb/services/messages';
import { search } from '@/server/kb/services/search';
import { createCategory, createSpace } from '@/server/kb/services/spaces';
import { MemoryJobCardRepo } from '@/server/prep/repo/memory';
import { generateJobQuestions, setQuestionCards } from '@/server/prep/questions-service';
import { maskPiiPlaceholders } from '@/server/resume/redact';
import { UID, memCtx } from './helpers';

const PHONE = '13800138000';
const EMAIL = 'probe.user@fictional.test';
const ID_OK = '310115199506121234';
const RAW = [PHONE, EMAIL, ID_OK] as const;

const TITLE = '虚构标题';
const QUESTION = '虚构问题不含号码';

function probe(lead: string): string {
  return `${lead}联系电话 ${PHONE}，邮箱 ${EMAIL}，证件号 ${ID_OK}。`;
}

function leaked(text: string): string[] {
  return RAW.filter((item) => text.includes(item));
}

class CaptureEmbedder extends MockEmbedder implements Embedder {
  seen: string[][] = [];

  override async embed(texts: string[], scene: 'embedding'): Promise<number[][]> {
    this.seen.push([...texts]);
    return super.embed(texts, scene);
  }
}

async function placed(embedder: CaptureEmbedder, repo = new MemoryRepo()) {
  const ctx = memCtx(repo, UID, embedder);
  const space = await createSpace(ctx, { name: '虚构空间' });
  const cat = await createCategory(ctx, space.id, { name: '虚构分类' });
  return { ctx, cat };
}

async function note(ctx: Ctx, categoryId: string, content: string) {
  return createEntry(ctx, {
    title: TITLE,
    question: QUESTION,
    content_md: content,
    category_id: categoryId,
    status: 'active',
  });
}

describe('embed 入参占位，chunk_text 仍是原文', () => {
  const content = probe('仓颉检索词。');
  const chunk = [TITLE, QUESTION, content].join('\n');

  beforeEach(() => {
    clearRateLimitMemory();
    setQuestionCards(null);
  });

  afterEach(() => {
    clearRateLimitMemory();
    setQuestionCards(null);
  });

  it('writeEntryEmbedding 落库原文，送给 embedder 的是占位文本', async () => {
    const embedder = new CaptureEmbedder();
    const { ctx, cat } = await placed(embedder);
    const entry = await note(ctx, cat.id, content);
    expect(entry.embedding_status).toBe('done');
    expect(ctx.repo.embeddings[0]?.chunk_text).toBe(chunk);
    expect(embedder.seen).toEqual([[maskPiiPlaceholders(chunk)]]);
    expect(leaked(embedder.seen[0]?.[0] ?? '')).toEqual([]);
    expect(leaked(ctx.repo.embeddings[0]?.chunk_text ?? '')).toEqual([PHONE, EMAIL, ID_OK]);
  });

  it('AC-G-12 嵌入失败仍计 1 次，检索降级关键词且入参已占位', async () => {
    const embedder = new CaptureEmbedder();
    embedder.fail = true;
    const { ctx, cat } = await placed(embedder);
    const entry = await note(ctx, cat.id, content);
    expect(entry.embedding_status).toBe('pending');
    expect(ctx.repo.embeddingRetry.get(entry.id)).toBe(1);
    expect(ctx.repo.embeddings).toHaveLength(0);
    expect(embedder.seen[0]).toEqual([maskPiiPlaceholders(chunk)]);

    const found = await search(ctx, { query: content, mode: 'hybrid' });
    expect(found).toMatchObject({ degraded: true, mode_used: 'keyword', total: 1 });
    expect(found.items.map((item) => item.entry.id)).toEqual([entry.id]);
    expect(embedder.seen[1]).toEqual([maskPiiPlaceholders(content)]);
    expect(leaked(embedder.seen.flat().join('\n'))).toEqual([]);

    const calls = embedder.calls;
    const kw = await search(ctx, { query: content, mode: 'keyword' });
    expect(embedder.calls).toBe(calls);
    expect(kw).toMatchObject({ degraded: false, mode_used: 'keyword', total: 1 });
  });

  it('search 混合检索把占位后的检索词送给 embedder，关键词仍命中原文', async () => {
    const embedder = new CaptureEmbedder();
    const { ctx, cat } = await placed(embedder);
    await note(ctx, cat.id, content);
    embedder.seen.length = 0;
    const hit = await search(ctx, { query: content, mode: 'hybrid' });
    expect(hit).toMatchObject({ degraded: false, mode_used: 'hybrid', total: 1 });
    expect(embedder.seen).toEqual([[maskPiiPlaceholders(content)]]);
    expect(leaked(embedder.seen[0]?.[0] ?? '')).toEqual([]);
  });

  it('问答 retrieve 与历史 assistant 都不把三类原文送出', async () => {
    const embedder = new CaptureEmbedder();
    const llm = new MockLlm();
    const repo = new MemoryRepo();
    const ctx = memCtx(repo, UID, embedder, llm);
    const asked = probe('虚构提问：');
    const answered = probe('虚构回答：');
    const conv = await repo.insertConversation({
      user_id: UID,
      type: 'qa',
      title: null,
      use_kb: true,
      space_scope: { mode: 'all' },
      book_title: null,
      book_author: null,
    });
    await repo.insertMessage({
      conversation_id: conv.id,
      user_id: UID,
      role: 'user',
      content: asked,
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
    await repo.insertMessage({
      conversation_id: conv.id,
      user_id: UID,
      role: 'assistant',
      content: answered,
      citations: [],
      no_kb_hit: false,
      card_type: null,
      card_payload: null,
      feedback: null,
      model: 'grok-4.3',
      tokens_in: 0,
      tokens_out: 0,
      status: 'ok',
    });
    const next = probe('下一问：');
    const res = await sendMessage(ctx, conv.id, { content: next });
    expect(res.status).toBe(200);
    expect(embedder.seen).toEqual([[maskPiiPlaceholders(next)]]);
    const sent = llm.lastReq?.messages.map((message) => message.content).join('\n') ?? '';
    expect(leaked(sent)).toEqual([]);
    const assistant = llm.lastReq?.messages.find((message) => message.role === 'assistant');
    expect(assistant?.content).toBe(maskPiiPlaceholders(answered));
    const stored = await repo.listMessages(UID, conv.id);
    expect(
      stored.some((message) => message.role === 'assistant' && message.content === answered),
    ).toBe(true);
    expect(
      stored.filter((message) => message.role === 'user').map((message) => message.content),
    ).toEqual([asked, next]);
  });

  it('押题 kbHits 把占位后的 JD 前缀送给 embedder，岗位卡仍存原文', async () => {
    const embedder = new CaptureEmbedder();
    const repo = new MemoryRepo();
    repo.featureQuestionsEnabled = true;
    const llm: Llm = {
      chat: () => {
        throw new Error('stop after embed');
      },
      async *stream() {
        throw new Error('unused');
      },
    };
    const ctx = memCtx(repo, UID, embedder, llm);
    const cards = new MemoryJobCardRepo(() => new Date('2026-10-28T02:00:00.000Z'));
    setQuestionCards(cards);
    const jd = probe('虚构岗位说明。');
    const card = await cards.create({ user_id: UID, title: '虚构岗位', jd_text: jd });
    const res = await generateJobQuestions(ctx, card.id);
    expect(res.status).toBe(202);
    expect(embedder.seen).toEqual([[maskPiiPlaceholders([...jd].slice(0, 200).join(''))]]);
    expect(leaked(embedder.seen.flat().join('\n'))).toEqual([]);
    expect((await cards.get(UID, card.id))?.jd_text).toBe(jd);
  });
});
