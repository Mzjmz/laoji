import '@/server/kb/deps';
import { getDeps, requireUser } from '@/server/kb/context';
import { handle, json } from '@/server/http/respond';
import { analysisRepoFor, generateBreakdown } from '@/server/prep/breakdown';

type P = { params: Promise<{ jobCardId: string }> };
export const runtime = 'nodejs';
export const maxDuration = 60;

export const POST = handle(async (req: Request, { params }: P) => {
  const startedAt = Date.now();
  const ctx = await requireUser(req, getDeps(req));
  const { jobCardId } = await params;
  return json(
    await generateBreakdown(ctx, jobCardId, {
      deadlineAt: startedAt + maxDuration * 1000,
      repo: analysisRepoFor(req),
    }),
    202,
  );
});
