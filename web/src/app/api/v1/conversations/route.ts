import '@/server/kb/deps';
import { getDeps, requireUser } from '@/server/kb/context';
import { handle, json, readJson } from '@/server/http/respond';
import { createConversation, listConversations } from '@/server/kb/services/conversations';

export const runtime = 'nodejs';

export const GET = handle(async (req: Request) =>
  json(
    await listConversations(await requireUser(req, getDeps(req)), new URL(req.url).searchParams),
  ),
);
export const POST = handle(async (req: Request) => {
  const ctx = await requireUser(req, getDeps(req));
  return json(await createConversation(ctx, await readJson(req)), 201);
});
