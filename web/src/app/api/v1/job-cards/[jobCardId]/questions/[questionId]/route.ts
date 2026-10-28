import '@/server/kb/deps';
import { getDeps, requireUser } from '@/server/kb/context';
import { handle, noContent, readJson } from '@/server/http/respond';
import { patchJobQuestion, questionsRepoFor } from '@/server/prep/questions-service';

type P = { params: Promise<{ jobCardId: string; questionId: string }> };
export const runtime = 'nodejs';

/** PATCH /job-cards/{id}/questions/{questionId}。改练习状态，不计次。 */
export const PATCH = handle(async (req: Request, { params }: P) => {
  const ctx = await requireUser(req, getDeps(req));
  const { jobCardId, questionId } = await params;
  await patchJobQuestion(ctx, jobCardId, questionId, await readJson(req), questionsRepoFor(req));
  return noContent();
});
