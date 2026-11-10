import '@/server/kb/deps';
import { getDeps, requireUser } from '@/server/kb/context';
import { gate, respondAccepted } from '@/server/http/detach';
import { handle, json } from '@/server/http/respond';
import { withDeadline } from '@/server/llm/deadline';
import { analysisRepoFor } from '@/server/prep/breakdown';
import { generateMatch } from '@/server/prep/match-service';

type P = { params: Promise<{ jobCardId: string }> };
export const runtime = 'nodejs';
/** 与 deadlineAt 同为 15 分钟。桥接不等 60s；兜底仍是 bridge 总时限。 */
export const maxDuration = 900;

/** POST /job-cards/{id}/match。重算要求 analyze_status=ready，成功计 1 次。 */
export const POST = handle(async (req: Request, { params }: P) => {
  const startedAt = Date.now();
  const ctx = withDeadline(await requireUser(req, getDeps(req)), startedAt + maxDuration * 1000);
  const { jobCardId } = await params;
  const accepted = gate<Awaited<ReturnType<typeof generateMatch>>>();
  const task = generateMatch(ctx, jobCardId, {
    charge: true,
    requireReady: true,
    repo: analysisRepoFor(req),
    onAccepted: accepted.ok,
  });
  return json(await respondAccepted(task, accepted.promise), 202);
});
