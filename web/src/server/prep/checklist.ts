import 'server-only';
import type { Ctx } from '@/server/kb/context';
import { toLlmHttpError } from '@/server/kb/llm';
import { HttpError, invalid, notFound } from '@/server/http/respond';
import { asObject, str, uuid, type Obj } from '@/server/http/validate';
import { prepProgress } from '@/lib/prep/progress';
import { LLMError } from '@/server/llm/types';
import { getJobCard as readMemoryJobCard, type PrepCardDb } from '@/server/prep/cards';
import { getPrepDeps } from '@/server/prep/deps';
import { commitPrepStep, logLatePrepResult } from '@/server/prep/reservation';
import { planPrepChecklist } from '@/server/prep/plan';
import {
  deriveAnalyzeStatus,
  type JobCardRepo,
  type JobCardRow,
  type StepStatus,
} from '@/server/prep/repo/types';
import {
  acceptPlan,
  prepFeaturesFromSnapshot,
  type PlanSource,
  type PrepFeatureSnapshot,
} from '@/server/prep/truth-strategy';

type Fence = { leaseToken?: string | null };

export type GetJobCard = (
  ctx: Ctx,
  id: string,
) => Promise<Awaited<ReturnType<typeof readMemoryJobCard>>>;

/** PREP_REPO=supabase 时返回请求上的仓库，其它取值返回 undefined。 */
export function checklistRepoFor(req: Request): JobCardRepo | undefined {
  if (process.env.PREP_REPO !== 'supabase') return undefined;
  return getPrepDeps(req).repo;
}

/** 传入 db 时保留 redact meta。只传仓库时 meta 为空，redact 不在 0002 列上。 */
export function readJobCard(repo: JobCardRepo, db?: PrepCardDb): GetJobCard {
  const store = db ?? ({ repo, meta: new Map() } as PrepCardDb);
  return (ctx, id) => readMemoryJobCard(ctx, store, id);
}

function rec(v: unknown): Obj | null {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Obj) : null;
}

/** 步骤 3 的输入：拆解技能，加上匹配里的缺口和部分掌握。读不到就不调用模型。 */
function sourceOf(row: JobCardRow): PlanSource | null {
  const breakdown = rec(row.breakdown_json);
  const match = rec(row.match_json);
  if (!breakdown || !match || typeof breakdown.summary !== 'string' || !breakdown.summary.trim())
    return null;
  if (!Array.isArray(breakdown.skills) || !Array.isArray(match.skills)) return null;
  const skills: PlanSource['skills'] = [];
  for (const raw of breakdown.skills) {
    const skill = rec(raw);
    const name = typeof skill?.name === 'string' ? skill.name.trim() : '';
    const kind = skill?.kind === 'hard' || skill?.kind === 'soft' ? skill.kind : null;
    if (!name || !kind) return null;
    skills.push({ name, kind });
  }
  const gaps: PlanSource['gaps'] = [];
  for (const raw of match.skills) {
    const skill = rec(raw);
    const name = typeof skill?.name === 'string' ? skill.name.trim() : '';
    const level =
      skill?.level === 'mastered' || skill?.level === 'partial' || skill?.level === 'gap'
        ? skill.level
        : null;
    if (!name || !level) return null;
    if (level === 'partial' || level === 'gap') gaps.push({ name, level });
  }
  return { summary: breakdown.summary.trim(), skills, gaps };
}

function progressFor(row: JobCardRow, step: StepStatus): 0 | 50 | 100 {
  const open = row.config_snapshot?.feature_questions_enabled === true;
  return prepProgress(
    {
      analyze_status: deriveAnalyzeStatus(step),
      step_status: step,
      questions_status: row.questions_status,
    },
    open,
  );
}

async function failPlan(repo: JobCardRepo, userId: string, id: string, step: StepStatus) {
  return repo.applyPlan(userId, id, {
    step_status: { ...step, plan: 'failed' },
    plan_json: null,
    last_error: 'prep.failed',
    progress: 0,
  });
}

/**
 * 步骤 3：经 plan.ts 生成备战清单。id 在这里生成，勾选和改文案不换 id，再次生成才换。
 * 不计 jobprep（步骤 1、2 已结算；失败不释放、不再扣）。
 * 第二参是 PrepCardDb，或 JobCardRepo 加 getJobCard。
 */
export async function generateChecklist(
  ctx: Ctx,
  dbOrRepo: PrepCardDb | JobCardRepo,
  idOrGet: string | GetJobCard,
  fenceOrId?: Fence | string,
  fence?: Fence,
): ReturnType<GetJobCard> {
  if (typeof idOrGet === 'function') {
    return runGenerate(ctx, dbOrRepo as JobCardRepo, idOrGet, fenceOrId as string, fence);
  }
  const db = dbOrRepo as PrepCardDb;
  return runGenerate(
    ctx,
    db.repo,
    (caller, id) => readMemoryJobCard(caller, db, id),
    idOrGet,
    fenceOrId as Fence | undefined,
  );
}

async function runGenerate(
  ctx: Ctx,
  repo: JobCardRepo,
  getJobCard: GetJobCard,
  jobCardId: string,
  fence?: Fence,
) {
  const row = await repo.get(ctx.userId, jobCardId);
  if (!row) throw notFound();
  const source = sourceOf(row);
  if (row.step_status.breakdown !== 'ok' || row.step_status.match !== 'ok' || !source) {
    throw new HttpError('STATE_CONFLICT', '要先完成岗位拆解和匹配');
  }
  const flags: PrepFeatureSnapshot = prepFeaturesFromSnapshot(row.config_snapshot);
  const base = row.step_status;
  await repo.applyPlan(ctx.userId, jobCardId, {
    step_status: { ...base, plan: 'running' },
    last_error: null,
    progress: 0,
  });
  try {
    const result = await planPrepChecklist(ctx, { source, flags, job_card_id: jobCardId });
    const accepted = acceptPlan(result.content, flags);
    const checklist = accepted.checklist.map((item) => ({
      id: crypto.randomUUID(),
      text: item.text,
      done: false,
      target_category_id: null as string | null,
    }));
    const plan: Record<string, unknown> = { checklist };
    if (accepted.strategy) plan.strategy = accepted.strategy;
    const step: StepStatus = { ...base, plan: 'ok' };
    const saved = await writePlan(ctx, jobCardId, fence, () =>
      repo.applyPlan(ctx.userId, jobCardId, {
        step_status: step,
        plan_json: plan,
        last_error: null,
        progress: progressFor(row, step),
      }),
    );
    if (saved === 'late') return getJobCard(ctx, jobCardId);
    if (!saved) throw notFound();
    return getJobCard(ctx, jobCardId);
  } catch (e) {
    const saved = await writePlan(ctx, jobCardId, fence, () =>
      failPlan(repo, ctx.userId, jobCardId, base),
    );
    if (e instanceof LLMError && e.code === 'AI_CIRCUIT_OPEN') throw toLlmHttpError(e);
    if (saved === 'late') return getJobCard(ctx, jobCardId);
    if (!saved) throw notFound();
    return getJobCard(ctx, jobCardId);
  }
}

async function writePlan<T>(
  ctx: Ctx,
  jobCardId: string,
  fence: { leaseToken?: string | null } | undefined,
  write: () => Promise<T>,
): Promise<T | 'late'> {
  const token = fence?.leaseToken;
  if (!token) return write();
  const outcome = await commitPrepStep({
    jobCardId,
    token,
    now: ctx.clock.now().getTime(),
    allowSettled: true,
    write,
  });
  if (outcome.ok) return outcome.value;
  await logLatePrepResult(ctx.repo, ctx.userId, jobCardId, 'plan');
  return 'late';
}

function itemsOf(body: unknown, prev: { id: string; target_category_id: string | null }[]) {
  const b = asObject(body);
  if (!Array.isArray(b.items)) throw invalid('items', 'must_be_array');
  if (b.items.length > 50) throw invalid('items', 'max_items_50');
  const seen = new Set<string>();
  const kept = new Map(prev.map((item) => [item.id, item.target_category_id]));
  return b.items.map((raw) => {
    const item = asObject(raw, 'id');
    if (typeof item.id !== 'string' || item.id.trim().length < 1) throw invalid('id', 'required');
    const id = item.id.trim();
    if (seen.has(id)) throw invalid('id', 'duplicate');
    seen.add(id);
    if (item.done !== undefined && typeof item.done !== 'boolean')
      throw invalid('done', 'must_be_boolean');
    let target = kept.get(id) ?? null;
    if (item.target_category_id === null) target = null;
    else if (item.target_category_id !== undefined)
      target = uuid(item.target_category_id, 'target_category_id');
    return {
      id,
      text: str(item.text, 'text', { min: 1, max: 200, trim: true }),
      done: item.done === true,
      target_category_id: target,
    };
  });
}

function storedItems(row: JobCardRow) {
  const plan = rec(row.plan_json);
  const list = plan && Array.isArray(plan.checklist) ? plan.checklist : [];
  return list.flatMap((raw) => {
    const item = rec(raw);
    if (!item || typeof item.id !== 'string') return [];
    const target = item.target_category_id;
    return [{ id: item.id, target_category_id: typeof target === 'string' ? target : null }];
  });
}

/** PATCH /job-cards/{id}/checklist。勾选、增删、改文案；id 保持客户端传入的值。不计次。 */
export async function patchChecklist(
  ctx: Ctx,
  repo: JobCardRepo,
  getJobCard: GetJobCard,
  jobCardId: string,
  body: unknown,
) {
  const row = await repo.get(ctx.userId, jobCardId);
  if (!row) throw notFound();
  const checklist = itemsOf(body, storedItems(row));
  const saved = await repo.applyPlan(ctx.userId, jobCardId, { checklist });
  if (!saved) throw notFound();
  return getJobCard(ctx, jobCardId);
}
