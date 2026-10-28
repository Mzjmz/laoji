import '@/server/kb/deps';
import { getDeps, requireUser } from '@/server/kb/context';
import { handle } from '@/server/http/respond';
import { postQuestions } from '@/server/prep/flags';

type P = { params: Promise<{ jobCardId: string }> };
export const runtime = 'nodejs';
export const maxDuration = 60;

/** POST /job-cards/{id}/questions。feature_questions_enabled=false 时 403，不计次。 */
export const POST = handle(async (req: Request, { params }: P) => {
  const ctx = await requireUser(req, getDeps(req));
  const { jobCardId } = await params;
  return postQuestions(ctx, jobCardId);
});
