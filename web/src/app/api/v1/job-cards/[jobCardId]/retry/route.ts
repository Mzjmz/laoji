import '@/server/kb/deps';
import { getDeps, requireUser } from '@/server/kb/context';
import { gate, respondAccepted } from '@/server/http/detach';
import { handle, json } from '@/server/http/respond';
import { retryJobCard, retryRepoFor, type RetryRunningCard } from '@/server/prep/retry';

type P = { params: Promise<{ jobCardId: string }> };
export const runtime = 'nodejs';
/** 与 deadlineAt 同为 15 分钟。桥接不等 60s；兜底仍是 bridge 总时限。 */
export const maxDuration = 900;

/** POST /job-cards/{id}/retry。只重跑失败步，不另占 jobprep_daily。 */
export const POST = handle(async (req: Request, { params }: P) => {
  const startedAt = Date.now();
  const ctx = await requireUser(req, getDeps(req));
  const { jobCardId } = await params;
  const accepted = gate<RetryRunningCard>();
  const task = retryJobCard(ctx, jobCardId, {
    deadlineAt: startedAt + maxDuration * 1000,
    repo: retryRepoFor(req),
    onAccepted: accepted.ok,
  });
  return json(await respondAccepted(task, accepted.promise), 202);
});
