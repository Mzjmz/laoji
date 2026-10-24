import '@/server/kb/deps';
import { getDeps, requireUser } from '@/server/kb/context';
import { handle, readJson } from '@/server/http/respond';
import { sendMessage } from '@/server/kb/services/messages';

type P = { params: Promise<{ conversationId: string }> };
export const runtime = 'nodejs';
/** 流式问答保留最近上下文，路由最长 300s。 */
export const maxDuration = 300;

export const POST = handle(async (req: Request, { params }: P) => {
  const ctx = await requireUser(req, getDeps(req));
  return sendMessage(ctx, (await params).conversationId, await readJson(req), req.signal);
});
