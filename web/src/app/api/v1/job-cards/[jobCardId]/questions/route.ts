import '@/server/kb/deps';
import { getDeps, requireUser } from '@/server/kb/context';
import { handle } from '@/server/http/respond';
import { postQuestions } from '@/server/prep/flags';
import { questionsRepoFor, registerQuestionsService } from '@/server/prep/questions-service';

registerQuestionsService();

type P = { params: Promise<{ jobCardId: string }> };
export const runtime = 'nodejs';
export const maxDuration = 60;

/** POST /job-cards/{id}/questions。开关关闭 403；打开后预扣 questions_daily。 */
export const POST = handle(async (req: Request, { params }: P) => {
  const ctx = await requireUser(req, getDeps(req));
  const { jobCardId } = await params;
  return postQuestions(ctx, jobCardId, questionsRepoFor(req));
});
