import '@/server/kb/deps';
import { getDeps, requireUser } from '@/server/kb/context';
import { gate, respondAccepted } from '@/server/http/detach';
import { handle, json } from '@/server/http/respond';
import { analysisRepoFor } from '@/server/prep/breakdown';
import { runPrepPipeline } from '@/server/prep/pipeline';

type P = { params: Promise<{ jobCardId: string }> };
export const runtime = 'nodejs';
/** 与 deadlineAt 同为 15 分钟。桥接不等 60s/300s；兜底仍是 bridge 总时限。 */
export const maxDuration = 900;

export const POST = handle(async (req: Request, { params }: P) => {
  const startedAt = Date.now();
  const ctx = await requireUser(req, getDeps(req));
  const { jobCardId } = await params;
  const accepted = gate<Awaited<ReturnType<typeof runPrepPipeline>>>();
  const task = runPrepPipeline(ctx, jobCardId, crypto.randomUUID(), analysisRepoFor(req), {
    deadlineAt: startedAt + maxDuration * 1000,
    onAccepted: accepted.ok,
  });
  return json(await respondAccepted(task, accepted.promise), 202);
});
