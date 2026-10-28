import '@/server/kb/deps';
import { getDeps, requireUser } from '@/server/kb/context';
import { handle, json } from '@/server/http/respond';
import { analysisRepoFor } from '@/server/prep/breakdown';
import { generateMatch } from '@/server/prep/match-service';

type P = { params: Promise<{ jobCardId: string }> };
export const runtime = 'nodejs';
export const maxDuration = 60;

/** POST /job-cards/{id}/match。重算要求 analyze_status=ready，成功计 1 次。 */
export const POST = handle(async (req: Request, { params }: P) => {
  const ctx = await requireUser(req, getDeps(req));
  const { jobCardId } = await params;
  return json(
    await generateMatch(ctx, jobCardId, {
      charge: true,
      requireReady: true,
      repo: analysisRepoFor(req),
    }),
    202,
  );
});
