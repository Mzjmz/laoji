/** MOCK_RETRIEVAL_SCORE：解析，以及问答 / 面试准备的无依据阈值边界。 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearRateLimitMemory } from '@/server/http/rate-limit';
import { MockEmbedder } from '@/server/kb/embed';
import { MockLlm, type Llm } from '@/server/kb/llm';
import { MemoryRepo } from '@/server/kb/repo/memory';
import type { SearchHitRow } from '@/server/kb/repo/types';
import {
  applyRetrievalScore,
  retrievalScoreFromEnv,
} from '@/server/kb/retrieval-score-hook';
import { createConversation } from '@/server/kb/services/conversations';
import { sendMessage } from '@/server/kb/services/messages';
import { PrepCardDb } from '@/server/prep/cards';
import { setQuestionCards, generateJobQuestions } from '@/server/prep/questions-service';
import { maskPiiPlaceholders } from '@/server/resume/redact';
import { memCtx, UID } from './helpers';
import { JD, note, pack, ready } from '../prep/questions-fixture';

const ON = { TEST_HOOKS_ENABLED: 'true', APP_ENV: 'dev', VERCEL_ENV: '' };
const QUOTE = '项目里用Spark做离线计算日批稳定';
const ASK = '问老己这条边界问句';

function envOf(score: string, extra: Record<string, string | undefined> = {}) {
  return { ...ON, MOCK_RETRIEVAL_SCORE: score, ...extra };
}

function hit(score: number, vec: number): SearchHitRow {
  return { entry_id: 'e1', kw_score: 0.2, vec_score: vec, score };
}

afterEach(() => {
  vi.unstubAllEnvs();
  setQuestionCards(null);
  clearRateLimitMemory();
});

describe('retrievalScoreFromEnv', () => {
  it('合法串给出两项，顺序和空格不影响', () => {
    expect(retrievalScoreFromEnv(envOf('hybrid=0.34,vector=0.46'))).toEqual({
      hybrid: 0.34,
      vector: 0.46,
    });
    expect(retrievalScoreFromEnv(envOf(' vector=1, hybrid=0 '))).toEqual({ hybrid: 0, vector: 1 });
  });

  it('缺一项时只返回给出的名字', () => {
    expect(retrievalScoreFromEnv(envOf('hybrid=0.35'))).toEqual({ hybrid: 0.35 });
    expect(retrievalScoreFromEnv(envOf('vector=0.44'))).toEqual({ vector: 0.44 });
  });

  it('名字、数字或重复项非法时整串忽略', () => {
    expect(retrievalScoreFromEnv(envOf('hybrid=abc,vector=0.44'))).toBeNull();
    expect(retrievalScoreFromEnv(envOf('hybrid=0.34,keyword=0.5'))).toBeNull();
    expect(retrievalScoreFromEnv(envOf('hybrid=0.34,vector=0.44,hybrid=0.2'))).toBeNull();
    expect(retrievalScoreFromEnv(envOf('nope'))).toBeNull();
  });

  it('越界整串忽略', () => {
    expect(retrievalScoreFromEnv(envOf('hybrid=1.01,vector=0.44'))).toBeNull();
    expect(retrievalScoreFromEnv(envOf('hybrid=-0.01,vector=0.44'))).toBeNull();
    expect(retrievalScoreFromEnv(envOf('vector=2'))).toBeNull();
  });

  it('TEST_HOOKS_ENABLED 不为 true 或 APP_ENV=prod 时不解析', () => {
    const score = 'hybrid=0.34,vector=0.44';
    expect(retrievalScoreFromEnv(envOf(score, { TEST_HOOKS_ENABLED: 'false' }))).toBeNull();
    expect(retrievalScoreFromEnv(envOf(score, { TEST_HOOKS_ENABLED: '1' }))).toBeNull();
    expect(retrievalScoreFromEnv(envOf(score, { TEST_HOOKS_ENABLED: undefined }))).toBeNull();
    expect(retrievalScoreFromEnv(envOf(score, { APP_ENV: 'prod' }))).toBeNull();
    expect(retrievalScoreFromEnv(envOf(score, { APP_ENV: 'production' }))).toBeNull();
  });
});

describe('applyRetrievalScore', () => {
  const rows = [hit(0.8, 0.7), { ...hit(0.6, 0.5), entry_id: 'e2' }];

  it('打开时替换给出的分，没给的一项保持原值', () => {
    const both = applyRetrievalScore(rows, envOf('hybrid=0.34,vector=0.44'));
    expect(both.map((row) => [row.entry_id, row.score, row.vec_score, row.kw_score])).toEqual([
      ['e1', 0.34, 0.44, 0.2],
      ['e2', 0.34, 0.44, 0.2],
    ]);
    expect(rows[0]?.score).toBe(0.8);
    const hybridOnly = applyRetrievalScore(rows, envOf('hybrid=0.35'));
    expect(hybridOnly[0]).toMatchObject({ score: 0.35, vec_score: 0.7 });
  });

  it('钩子关闭、prod 或整串非法时原样返回', () => {
    const score = 'hybrid=0.34,vector=0.44';
    expect(applyRetrievalScore(rows, envOf(score, { TEST_HOOKS_ENABLED: 'false' }))).toBe(rows);
    expect(applyRetrievalScore(rows, envOf(score, { APP_ENV: 'prod' }))).toBe(rows);
    expect(
      applyRetrievalScore(rows, envOf(score, { APP_ENV: 'dev', VERCEL_ENV: 'production' })),
    ).toBe(rows);
    expect(applyRetrievalScore(rows, envOf('hybrid=1.2'))).toBe(rows);
    expect(applyRetrievalScore(rows, envOf(score, { TEST_HOOKS_ENABLED: 'true' }))).not.toBe(rows);
  });
});

function armScore(score: string, extra: Record<string, string> = {}) {
  vi.stubEnv('TEST_HOOKS_ENABLED', extra.TEST_HOOKS_ENABLED ?? 'true');
  vi.stubEnv('APP_ENV', extra.APP_ENV ?? 'dev');
  vi.stubEnv('VERCEL_ENV', extra.VERCEL_ENV ?? '');
  vi.stubEnv('MOCK_RETRIEVAL_SCORE', score);
  vi.stubEnv('PREP_REPO', '');
}

async function seedHit(repo: MemoryRepo, embedder: MockEmbedder, query: string) {
  const entry = await note(repo, UID, QUOTE);
  const masked = maskPiiPlaceholders([...query].slice(0, 200).join(''));
  const [vec] = await embedder.embed([masked], 'embedding');
  await repo.upsertEmbedding({
    entry_id: entry.id,
    chunk_index: 0,
    user_id: UID,
    space_id: entry.space_id,
    chunk_text: entry.title,
    model: embedder.model,
    embedding: vec!,
  });
  const found = await repo.searchEntries(UID, {
    query: masked,
    mode: 'hybrid',
    sort: 'relevance',
    offset: 0,
    limit: 5,
    query_vec: vec ?? null,
    model: embedder.model,
  });
  expect(found.hits.some((row) => row.entry_id === entry.id && row.vec_score >= 0.45)).toBe(true);
  return entry;
}

function readSse(text: string): { event?: string; data: Record<string, unknown> }[] {
  return text
    .split('\n\n')
    .filter((block) => block.trim())
    .map((block) => {
      const event = block
        .split('\n')
        .find((line) => line.startsWith('event: '))
        ?.slice('event: '.length);
      const raw = block
        .split('\n')
        .find((line) => line.startsWith('data: '))
        ?.slice('data: '.length);
      return { event, data: raw ? (JSON.parse(raw) as Record<string, unknown>) : {} };
    });
}

async function qaBox(query: string) {
  const repo = new MemoryRepo();
  const embedder = new MockEmbedder();
  const llm = new MockLlm();
  llm.deltas = ['依据[1]。'];
  const ctx = memCtx(repo, UID, embedder, llm);
  const entry = await seedHit(repo, embedder, query);
  return { repo, ctx, entry };
}

async function ask(box: Awaited<ReturnType<typeof qaBox>>, query: string) {
  const conv = await createConversation(box.ctx, { type: 'qa', use_kb: true });
  const res = await sendMessage(box.ctx, conv.id, { content: query });
  const text = await res.text();
  expect(res.status, text).toBe(200);
  const assistant = box.repo.messages.find(
    (row) => row.conversation_id === conv.id && row.role === 'assistant',
  );
  return { events: readSse(text), assistant };
}

describe('问答 MOCK_RETRIEVAL_SCORE（AC-08-2 / AC-08-6(c)）', () => {
  it('0.34/0.44 时 no_kb_hit=true 且无引用，0.35 或 0.45 时有引用', async () => {
    const box = await qaBox(ASK);
    armScore('hybrid=0.34,vector=0.44');
    const low = await ask(box, ASK);
    expect(low.events.some((event) => event.event === 'citations')).toBe(false);
    expect(low.events.at(-1)?.data).toMatchObject({ no_kb_hit: true });
    expect(low.assistant).toMatchObject({ no_kb_hit: true, citations: [] });

    armScore('hybrid=0.35,vector=0.44');
    const byHybrid = await ask(box, ASK);
    expect(byHybrid.events.at(-1)?.data).toMatchObject({ no_kb_hit: false });
    expect(byHybrid.assistant?.citations).toEqual([
      expect.objectContaining({ entry_id: box.entry.id }),
    ]);

    armScore('hybrid=0.34,vector=0.45');
    const byVector = await ask(box, ASK);
    expect(byVector.events.at(-1)?.data).toMatchObject({ no_kb_hit: false });
    expect(byVector.assistant?.citations?.map((row) => row.entry_id)).toEqual([box.entry.id]);
  });

  it('TEST_HOOKS_ENABLED 不为 true 或 APP_ENV=prod 时问答仍按原分引用', async () => {
    armScore('hybrid=0.34,vector=0.44', { TEST_HOOKS_ENABLED: 'false' });
    const keptBox = await qaBox(ASK);
    const kept = await ask(keptBox, ASK);
    expect(kept.assistant?.no_kb_hit).toBe(false);
    expect(kept.assistant?.citations?.map((row) => row.entry_id)).toEqual([keptBox.entry.id]);

    armScore('hybrid=0.34,vector=0.44', { APP_ENV: 'prod', TEST_HOOKS_ENABLED: 'true' });
    const prodBox = await qaBox(`${ASK}正式`);
    const ignored = await ask(prodBox, `${ASK}正式`);
    expect(ignored.assistant?.no_kb_hit).toBe(false);
    expect(ignored.assistant?.citations?.map((row) => row.entry_id)).toEqual([prodBox.entry.id]);
  });
});

function questionLlm(body: unknown): Llm {
  return {
    async chat() {
      return {
        content: JSON.stringify(body),
        model: 'grok-4.3',
        attempts: 1,
        usage: { tokens_in: 0, tokens_cached: 0, tokens_out: 0 },
        cost_usd: 0,
      };
    },
    async *stream() {
      throw new Error('unused');
    },
  };
}

describe('面试准备 MOCK_RETRIEVAL_SCORE（AC-08-2 / AC-08-6(c)）', () => {
  it('0.34/0.44 不算命中，0.35 或 0.45 保留条目，钩子关闭时忽略低分', async () => {
    const repo = new MemoryRepo();
    repo.featureQuestionsEnabled = true;
    const embedder = new MockEmbedder();
    const entry = await seedHit(repo, embedder, JD);
    const ctx = memCtx(
      repo,
      UID,
      embedder,
      questionLlm(
        pack([{ index: 2, patch: { basis: 'entry', quote: QUOTE, entry_ids: [entry.id] } }]),
      ),
    );
    const db = new PrepCardDb();
    setQuestionCards(db.repo);
    const card = await ready(db, { jd_text: JD });

    async function generate(score: string, extra: Record<string, string> = {}) {
      armScore(score, extra);
      clearRateLimitMemory();
      const res = await generateJobQuestions(ctx, card.id);
      const text = await res.text();
      expect(res.status, text).toBe(202);
      return JSON.parse(text) as {
        generic_questions: boolean;
        questions: { basis: string; entry_ids: string[] }[];
      };
    }

    const low = await generate('hybrid=0.34,vector=0.44');
    expect(low.generic_questions).toBe(true);
    expect(low.questions.every((question) => question.entry_ids.length === 0)).toBe(true);

    const byHybrid = await generate('hybrid=0.35,vector=0.44');
    expect(byHybrid.generic_questions).toBe(false);
    expect(
      byHybrid.questions.some(
        (question) => question.basis === 'entry' && question.entry_ids.includes(entry.id),
      ),
    ).toBe(true);

    const byVector = await generate('hybrid=0.34,vector=0.45');
    expect(
      byVector.questions.some(
        (question) => question.basis === 'entry' && question.entry_ids.includes(entry.id),
      ),
    ).toBe(true);

    const off = await generate('hybrid=0.34,vector=0.44', { TEST_HOOKS_ENABLED: 'false' });
    expect(
      off.questions.some(
        (question) => question.basis === 'entry' && question.entry_ids.includes(entry.id),
      ),
    ).toBe(true);
  });
});
