import 'server-only';
import type { components } from '@/api/generated/schema';
import type { Ctx } from '@/server/kb/context';
import { HttpError, notFound } from '@/server/http/respond';
import { PrepCardDb } from '@/server/prep/cards';
import {
  breakdownCards,
  breakdownHold,
  generateBreakdown,
  toJobCard,
} from '@/server/prep/breakdown';
import { generateChecklist } from '@/server/prep/checklist';
import { generateMatch, setMatchCards } from '@/server/prep/match-service';
import type { MemoryJobCardRepo } from '@/server/prep/repo/memory';

type JobCard = components['schemas']['JobCard'];

function cards(): MemoryJobCardRepo {
  const repo = breakdownCards();
  setMatchCards(repo);
  return repo;
}

/** 步骤 2 失败：步骤 3 标 skipped，不调用模型，预留继续留着。 */
async function skipPlan(repo: MemoryJobCardRepo, userId: string, id: string): Promise<JobCard> {
  const row = await repo.get(userId, id);
  if (!row) throw notFound();
  await repo.updateStepStatus(userId, id, {
    breakdown: 'ok',
    match: 'failed',
    plan: 'skipped',
  });
  await repo.applyPlan(userId, id, { progress: 0 });
  const saved = await repo.get(userId, id);
  if (!saved) throw notFound();
  return toJobCard(saved);
}

/** 步骤 2 成功才入账。hold.settle 重复调用只记第一次。 */
async function settleStep2(jobCardId: string): Promise<void> {
  const hold = breakdownHold(jobCardId);
  if (hold) await hold.settle();
}

function runPlan(ctx: Ctx, repo: MemoryJobCardRepo, jobCardId: string) {
  return generateChecklist(ctx, new PrepCardDb(repo), jobCardId);
}

/**
 * 步骤 2 成功 → 结算一次再跑步骤 3。
 * 步骤 2 失败 → 步骤 3 skipped，不计次。步骤 3 失败不再动配额。
 */
async function runFromMatch(ctx: Ctx, repo: MemoryJobCardRepo, jobCardId: string) {
  await generateMatch(ctx, jobCardId, { charge: false, requireReady: false });
  const row = await repo.get(ctx.userId, jobCardId);
  if (!row) throw notFound();
  if (row.step_status.match !== 'ok') return skipPlan(repo, ctx.userId, jobCardId);
  await settleStep2(jobCardId);
  return runPlan(ctx, repo, jobCardId);
}

/** 步骤 1→2→3。步骤 1 失败已释放预留，不再跑后面两步。 */
export async function runPrepPipeline(ctx: Ctx, jobCardId: string) {
  const repo = cards();
  const first = await generateBreakdown(ctx, jobCardId);
  if (first.step_status?.breakdown !== 'ok') return first;
  return runFromMatch(ctx, repo, jobCardId);
}

/**
 * 只重跑失败步。步骤 2 失败则重跑 2 和 3，成功时结算一次（若尚未结算）。
 * 步骤 3 失败只跑 3，不释放、不再扣。
 */
export async function retryPrepPipeline(ctx: Ctx, jobCardId: string) {
  const repo = cards();
  const row = await repo.get(ctx.userId, jobCardId);
  if (!row) throw notFound();
  if (row.analyze_status !== 'partial') {
    throw new HttpError('STATE_CONFLICT', '只有部分失败可以重试', { reason: 'not_partial' });
  }
  if (row.step_status.match !== 'ok') return runFromMatch(ctx, repo, jobCardId);
  return runPlan(ctx, repo, jobCardId);
}
