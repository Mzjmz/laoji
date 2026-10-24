import '@/server/kb/deps';
import { getDeps, requireUser } from '@/server/kb/context';
import { handle, json, noContent, readJson } from '@/server/http/respond';
import {
  deleteConversation,
  getConversation,
  updateConversation,
} from '@/server/kb/services/conversations';

type P = { params: Promise<{ conversationId: string }> };
export const runtime = 'nodejs';

export const GET = handle(async (req: Request, { params }: P) =>
  json(await getConversation(await requireUser(req, getDeps(req)), (await params).conversationId)),
);
export const PATCH = handle(async (req: Request, { params }: P) => {
  const ctx = await requireUser(req, getDeps(req));
  return json(await updateConversation(ctx, (await params).conversationId, await readJson(req)));
});
export const DELETE = handle(async (req: Request, { params }: P) => {
  const ctx = await requireUser(req, getDeps(req));
  await deleteConversation(ctx, (await params).conversationId);
  return noContent();
});
