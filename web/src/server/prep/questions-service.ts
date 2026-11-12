import 'server-only';
import { prepProgress } from '@/lib/prep/progress';
import type { Ctx } from '@/server/kb/context';
import type { EntryRow } from '@/server/kb/repo/types';
import { applyRetrievalScore } from '@/server/kb/retrieval-score-hook';
import { trackPrepEvent, trackServerEvent } from '@/server/kb/services/events';
import { holdQuota } from '@/server/kb/services/quota-hold';
import { toLlmHttpError } from '@/server/kb/llm';
import { HttpError, json, notFound } from '@/server/http/respond';
import { asObject, oneOf, uuid, type Obj } from '@/server/http/validate';
import { LLMError } from '@/server/llm/types';
import { assertJobprepRate } from '@/server/prep/breakdown';
import { readPrepFlags, setQuestionsOp } from '@/server/prep/flags';
import { prepCardDb } from '@/server/prep/cards';
import { getPrepDeps } from '@/server/prep/deps';
import { acceptQuestions } from '@/server/prep/questions-accept';
import { generatePrepQuestions } from '@/server/prep/questions';
import type { JobCardRepo, JobCardRow, QuestionsStatus } from '@/server/prep/repo/types';
import { maskPiiPlaceholders, residual } from '@/server/resume/redact';

const HYBRID_MIN = 0.35;
const VECTOR_MIN = 0.45;
const PRACTICE = ['unpracticed', 'viewed', 'mastered'] as const;

let cards: JobCardRepo | null = null;

/** 测试注入。传入 null 恢复 prepCardDb().repo。PREP_REPO=supabase 时路由传入的仓库优先。 */
export function setQuestionCards(repo: JobCardRepo | null): void {
  cards = repo;
}

/**
 * PREP_REPO=supabase 时，路由把 getPrepDeps(req).repo 传进来（用户客户端，查询仍带 user_id）。
 * 未设置或 memory 时返回 undefined，押题继续用注入仓库或 prepCardDb().repo。
 */
export function questionsRepoFor(req: Request): JobCardRepo | undefined {
  if (process.env.PREP_REPO !== 'supabase') return undefined;
  return getPrepDeps(req).repo;
}

function questionCards(routeRepo?: JobCardRepo): JobCardRepo {
  if (process.env.PREP_REPO === 'supabase') {
    if (!routeRepo) throw new Error('PREP_REPO=supabase requires the route repo');
    return routeRepo;
  }
  return cards ?? prepCardDb().repo;
}

function asRec(v: unknown): Obj | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : null;
}

function phaseOf(row: JobCardRow): 'running' | 'awaiting_retry' | 'done' | 'failed' {
  const step = row.step_status;
  if (
    row.analyze_status === 'generating' ||
    step.breakdown === 'running' ||
    step.match === 'running' ||
    step.plan === 'running'
  ) {
    return 'running';
  }
  if (row.analyze_status === 'failed') return 'failed';
  if (row.analyze_status === 'partial') return 'awaiting_retry';
  return 'done';
}

function toCard(row: JobCardRow) {
  const snap = row.resume_snapshot;
  return {
    id: row.id,
    phase: phaseOf(row),
    title: row.title,
    company: row.company,
    has_resume: snap != null && snap.length > 0 && residual(snap) === 0,
    analyze_status: row.analyze_status,
    step_status: row.step_status,
    questions_status: row.questions_status,
    match_score: row.match_score,
    match_basis: row.match_basis,
    confidence: row.confidence,
    progress: row.progress,
    updated_at: row.updated_at,
    jd_text: row.jd_text,
    resume_file_id: row.resume_file_id,
    self_intro: row.self_intro,
    stale: row.stale,
    last_error: row.last_error,
    generic_questions: row.generic_questions,
    questions: row.questions_json,
  };
}

function progressFor(row: JobCardRow, status: QuestionsStatus): 0 | 50 | 100 {
  return prepProgress(
    {
      analyze_status: row.analyze_status,
      step_status: row.step_status,
      questions_status: status,
    },
    true,
  );
}

/** 知识库命中沿用 F08：混合分 ≥0.35 或向量分 ≥0.45，最多 5 条。 */
async function kbHits(ctx: Ctx, jd: string): Promise<Map<string, string>> {
  const query = [...jd].slice(0, 200).join('');
  let queryVec: number[] | null = null;
  let mode: 'hybrid' | 'keyword' = 'hybrid';
  try {
    // 关键词仍用原文 query。向量只看占位后的副本。
    const [vec] = await ctx.embedder.embed([maskPiiPlaceholders(query)], 'embedding');
    if (!vec?.length) throw new Error('empty embedding');
    queryVec = vec;
  } catch {
    mode = 'keyword';
  }
  const { hits: found } = await ctx.repo.searchEntries(ctx.userId, {
    query,
    mode,
    sort: 'relevance',
    offset: 0,
    limit: 5,
    query_vec: queryVec,
    model: ctx.embedder.model,
  });
  const hits = applyRetrievalScore(found, process.env);
  const citeable = hits.filter((hit) => hit.score >= HYBRID_MIN || hit.vec_score >= VECTOR_MIN);
  if (!citeable.length) return new Map();
  const rows = await ctx.repo.getEntriesByIds(
    ctx.userId,
    citeable.map((hit) => hit.entry_id),
  );
  const out = new Map<string, string>();
  for (const entry of rows) {
    if (entry.status !== 'active') continue;
    out.set(entry.id, entryText(entry));
  }
  return out;
}

function entryText(entry: EntryRow): string {
  return [entry.title, entry.question, ...entry.key_points, entry.content_md]
    .filter(Boolean)
    .join('\n');
}

function resumeOf(row: JobCardRow): { id: string; text: string } | null {
  const snap = row.resume_snapshot && row.resume_snapshot.length > 0 ? row.resume_snapshot : null;
  if (!snap || residual(snap) > 0) return null;
  return { id: row.resume_file_id ?? row.id, text: snap };
}

/**
 * POST /job-cards/{id}/questions。
 * 开关关闭不预扣。打开后与岗位解析共用每分钟 2 次，预扣 questions_daily，失败释放。
 * 简历有残留、或没有快照，按无简历。三样材料都没有则只出 JD 通用题。
 */
export async function generateJobQuestions(
  ctx: Ctx,
  jobCardId: string,
  routeRepo?: JobCardRepo,
): Promise<Response> {
  const flags = await readPrepFlags(ctx);
  if (flags.feature_questions_enabled !== true) {
    throw new HttpError('FEATURE_DISABLED', '即将开放', { feature: 'feature_questions_enabled' });
  }
  const repo = questionCards(routeRepo);
  const row = await repo.get(ctx.userId, jobCardId);
  if (!row) throw notFound();
  await assertJobprepRate(ctx.userId);
  if (row.questions_status === 'generating') {
    throw new HttpError('TASK_IN_PROGRESS', '这张岗位卡正在生成', { phase: 'running' });
  }
  const hold = await holdQuota(ctx, 'questions_daily');
  const prev = {
    questions_status: row.questions_status,
    questions_json: row.questions_json,
    generic_questions: row.generic_questions,
    progress: row.progress,
  };
  const snapshot = { ...(row.config_snapshot ?? {}), feature_questions_enabled: true };
  try {
    await repo.applyQuestions(ctx.userId, jobCardId, {
      questions_status: 'generating',
      progress: progressFor(row, 'generating'),
      last_error: null,
      config_snapshot: snapshot,
    });
    const resume = resumeOf(row);
    const maskTally = { count: 0 };
    const self = row.self_intro?.trim() ? maskPiiPlaceholders(row.self_intro, maskTally) : '';
    const hits = await kbHits(ctx, row.jd_text ?? '');
    const generic = resume == null && hits.size === 0 && self === '';
    const result = await generatePrepQuestions(ctx, {
      jd_text: maskPiiPlaceholders(row.jd_text ?? '', maskTally),
      resume_text: resume ? maskPiiPlaceholders(resume.text, maskTally) : undefined,
      resume_id: resume?.id,
      self_intro: generic ? undefined : self || undefined,
      entries: generic
        ? undefined
        : [...hits].map(([id, text]) => ({ id, text: maskPiiPlaceholders(text, maskTally) })),
      job_card_id: jobCardId,
      redacted_count: maskTally.count,
    });
    const accepted = acceptQuestions(
      result.content,
      resume ? { text: maskPiiPlaceholders(resume.text) } : null,
      new Map([...hits].map(([id, text]) => [id, maskPiiPlaceholders(text)])),
      generic,
    );
    await hold.settle();
    const saved = await repo.applyQuestions(ctx.userId, jobCardId, {
      questions_status: 'ready',
      questions_json: accepted.questions,
      generic_questions: generic,
      progress: progressFor(row, 'ready'),
      last_error: null,
    });
    if (!saved) throw notFound();
    const secrets = [row.jd_text ?? '', resume?.text ?? '', row.self_intro ?? ''];
    await trackPrepEvent(
      ctx.repo,
      ctx.userId,
      'questions_generate',
      {
        job_card_id: jobCardId,
        question_count: accepted.questions.length,
        generic,
      },
      [...secrets, ...accepted.questions.map((question) => question.stem)],
    );
    await trackServerEvent(ctx.repo, ctx.userId, 'evidence_validation', {
      dropped_count: accepted.dropped,
      kept_count: accepted.kept,
    });
    return json(toCard(saved), 202);
  } catch (e) {
    await hold.release();
    const stopped = e instanceof LLMError && e.message === 'user stop';
    const lastError = stopped ? 'common.stopped' : 'prep.failed';
    const keep = Array.isArray(prev.questions_json) && prev.questions_json.length > 0;
    await repo.applyQuestions(
      ctx.userId,
      jobCardId,
      keep
        ? {
            questions_status: prev.questions_status === 'ready' ? 'ready' : 'failed',
            questions_json: prev.questions_json,
            generic_questions: prev.generic_questions,
            progress: prev.progress,
            last_error: lastError,
          }
        : {
            questions_status: 'failed',
            questions_json: null,
            generic_questions: false,
            progress: progressFor(row, 'failed'),
            last_error: lastError,
          },
    );
    if (e instanceof LLMError && e.code === 'AI_CIRCUIT_OPEN') throw toLlmHttpError(e);
    if (e instanceof HttpError) throw e;
    const saved = await repo.get(ctx.userId, jobCardId);
    if (!saved) throw notFound();
    return json(toCard(saved), 202);
  }
}

/** PATCH 单题练习状态。不计 questions_daily，不调模型。 */
export async function patchJobQuestion(
  ctx: Ctx,
  jobCardId: string,
  questionId: string,
  body: unknown,
  routeRepo?: JobCardRepo,
): Promise<void> {
  const repo = questionCards(routeRepo);
  const row = await repo.get(ctx.userId, uuid(jobCardId, 'jobCardId'));
  if (!row || !Array.isArray(row.questions_json)) throw notFound();
  const status = oneOf(asObject(body).status, 'status', PRACTICE);
  const id = uuid(questionId, 'questionId');
  let found = false;
  const next = row.questions_json.map((item) => {
    const rec = asRec(item);
    if (!rec || rec.id !== id) return item;
    found = true;
    return { ...rec, status };
  });
  if (!found) throw notFound();
  const saved = await repo.applyQuestions(ctx.userId, row.id, { questions_json: next });
  if (!saved) throw notFound();
}

export function registerQuestionsService(): void {
  setQuestionsOp((ctx, jobCardId, repo) => generateJobQuestions(ctx, jobCardId, repo));
}
