import '@/server/kb/deps';
import { getDeps, requireUser } from '@/server/kb/context';
import { handle, json } from '@/server/http/respond';
import { analysisRepoFor } from '@/server/prep/breakdown';
import { runPrepPipeline } from '@/server/prep/pipeline';

type P = { params: Promise<{ jobCardId: string }> };
export const runtime = 'nodejs';
/** 步骤 1→2→3，每步 60s（PRD §4.1）。平台 Fluid compute 上限 300s。 */
export const maxDuration = 180;

export const POST = handle(async (req: Request, { params }: P) => {
  const startedAt = Date.now();
  const ctx = await requireUser(req, getDeps(req));
  const { jobCardId } = await params;
  return json(
    await runPrepPipeline(ctx, jobCardId, crypto.randomUUID(), analysisRepoFor(req), {
      deadlineAt: startedAt + maxDuration * 1000,
    }),
    202,
  );
});
