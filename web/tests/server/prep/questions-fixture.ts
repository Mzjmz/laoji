import { afterEach, beforeEach } from 'vitest';
import { POST as postQuestions } from '@/app/api/v1/job-cards/[jobCardId]/questions/route';
import { clearRateLimitMemory } from '@/server/http/rate-limit';
import { setDeps } from '@/server/kb/context';
import { MockEmbedder } from '@/server/kb/embed';
import type { Llm } from '@/server/kb/llm';
import { MemoryRepo } from '@/server/kb/repo/memory';
import {
  ConfigProvider,
  InMemoryLogWriter,
  LLMGateway,
  MockProvider,
  StaticConfigSource,
} from '@/server/llm';
import { PrepCardDb, setPrepCardDb } from '@/server/prep/cards';
import { registerQuestionsService, setQuestionCards } from '@/server/prep/questions-service';
import { memCtx, UID } from '../kb/helpers';
import { call, TOKEN } from '../kb/route-helpers';

export const DAY = '2026-10-28';
export const JD = `负责离线数仓与指标口径。${'岗'.repeat(40)}`;
export const SNAP = '三年Hive数仓经验负责指标口径';
export const SELF = '我做过跨团队沟通推进需求';
export const ENTRY = '项目里用Spark做离线计算日批稳定';
export const CATS = [
  'self_awareness',
  'project',
  'technical',
  'behavioral',
  'learning',
  'pressure',
] as const;

export function usage(repo: MemoryRepo) {
  const row = repo.usage.get(`${UID}:${DAY}`)?.find((item) => item.key === 'questions_daily');
  return { used: row?.used ?? 0, reserved: row?.reserved ?? 0 };
}

export function pack(overrides: { index: number; patch: Record<string, unknown> }[] = []) {
  const questions = CATS.flatMap((category) =>
    [1, 2].map((n) => ({
      category,
      stem: `${category} 的第 ${n} 题请结合岗位`,
      skill: 'Hive',
      basis: 'jd',
      entry_ids: [] as string[],
      quote: '',
      points: ['考察口径是否清楚', '先写定义再举例'],
    })),
  );
  for (const over of overrides) Object.assign(questions[over.index]!, over.patch);
  return { questions };
}

export function install(flag = true) {
  const repo = new MemoryRepo();
  repo.featureQuestionsEnabled = flag;
  const embedder = new MockEmbedder();
  memCtx(repo, UID, embedder);
  const db = new PrepCardDb();
  let body: unknown = pack();
  const provider = new MockProvider({ reply: () => JSON.stringify(body) });
  const gw = new LLMGateway({
    provider,
    config: new ConfigProvider(new StaticConfigSource({}), 0),
    log: new InMemoryLogWriter(),
    env: { TEST_HOOKS_ENABLED: 'true', APP_ENV: 'dev' },
    sleep: async () => {},
    timeoutMsOverride: 30,
  });
  const llm: Llm = {
    chat: (req) => gw.chat(req),
    async *stream() {
      throw new Error('unused');
    },
  };
  setDeps({
    repo,
    clock: { now: () => new Date('2026-10-28T02:00:00.000Z') },
    embedder,
    llm,
    tokens: { verify: async (t) => (t === TOKEN ? UID : null) },
    rateLimit: async () => ({ ok: true, retryAfterSec: 0 }),
  });
  setPrepCardDb(db);
  setQuestionCards(db.repo);
  registerQuestionsService();
  return { repo, db, embedder, provider, setBody: (next: unknown) => (body = next) };
}

export async function ready(db: PrepCardDb, extra: Record<string, unknown> = {}) {
  const card = await db.repo.create({
    user_id: UID,
    title: '数据开发',
    jd_text: JD,
    ...extra,
  });
  await db.repo.applyBreakdown(UID, card.id, {
    step_status: { breakdown: 'ok', match: 'ok', plan: 'ok' },
  });
  return card;
}

export async function note(repo: MemoryRepo, userId: string, content: string) {
  const space = await repo.insertSpace({
    user_id: userId,
    name: `空间${userId.slice(0, 4)}`,
    type: 'custom',
    role_key: null,
    description: null,
    icon: null,
    sort: 0,
    is_system: false,
  });
  const cat = await repo.insertCategory({
    user_id: userId,
    space_id: space.id,
    parent_id: null,
    name: '笔记',
    sort: 0,
  });
  return repo.insertEntry({
    user_id: userId,
    space_id: space.id,
    category_id: cat.id,
    title: '数仓笔记',
    question: null,
    key_points: [],
    content_md: content,
    tags: [],
    difficulty: null,
    source_type: 'manual',
    source_ref_id: null,
    status: 'active',
  });
}

export function post(id: string) {
  return call(postQuestions, 'POST', {
    path: `/api/v1/job-cards/${id}/questions`,
    params: { jobCardId: id },
  });
}

export type Q = {
  id: string;
  category: string;
  basis: string;
  entry_ids: string[];
  points: string[];
  stem: string;
  status: string;
};

export function questionsOf(body: Record<string, unknown> | null): Q[] {
  return (body?.questions ?? []) as Q[];
}

export function useQuestionsHarness(): void {
  beforeEach(() => {
    clearRateLimitMemory();
    setQuestionCards(null);
    setPrepCardDb(null);
    setDeps(null);
  });
  afterEach(() => {
    clearRateLimitMemory();
    setQuestionCards(null);
    setPrepCardDb(null);
    setDeps(null);
  });
}
