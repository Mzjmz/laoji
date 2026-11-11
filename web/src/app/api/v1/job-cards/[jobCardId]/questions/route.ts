import '@/server/kb/deps';
import { getDeps, requireUser } from '@/server/kb/context';
import { handle } from '@/server/http/respond';
import { withDeadline } from '@/server/llm/deadline';
import { postQuestions } from '@/server/prep/flags';
import { questionsRepoFor, registerQuestionsService } from '@/server/prep/questions-service';

registerQuestionsService();

type P = { params: Promise<{ jobCardId: string }> };
export const runtime = 'nodejs';
/** 与 deadlineAt 同为 15 分钟。桥接不等 60s；兜底仍是 bridge 总时限。 */
export const maxDuration = 900;

/** POST /job-cards/{id}/questions。开关关闭 403；打开后预扣 questions_daily。 */
export const POST = handle(async (req: Request, { params }: P) => {
  const startedAt = Date.now();
  const ctx = withDeadline(await requireUser(req, getDeps(req)), startedAt + maxDuration * 1000);
  const { jobCardId } = await params;
  return postQuestions(ctx, jobCardId, questionsRepoFor(req));
});
