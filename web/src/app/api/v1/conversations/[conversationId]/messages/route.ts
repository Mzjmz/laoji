import '@/server/kb/deps';
import { getDeps, requireUser } from '@/server/kb/context';
import { handle, readJson } from '@/server/http/respond';
import { sendMessage } from '@/server/kb/services/messages';
import { withDeadline } from '@/server/llm/deadline';

type P = { params: Promise<{ conversationId: string }> };
export const runtime = 'nodejs';
/** 问答与对话走 bridge。maxDuration 与 deadlineAt 同为 15 分钟，页断开不取消。 */
export const maxDuration = 900;

export const POST = handle(async (req: Request, { params }: P) => {
  const startedAt = Date.now();
  const ctx = withDeadline(await requireUser(req, getDeps(req)), startedAt + maxDuration * 1000);
  return sendMessage(ctx, (await params).conversationId, await readJson(req), req.signal);
});
