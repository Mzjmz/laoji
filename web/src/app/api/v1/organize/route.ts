import '@/server/kb/deps';
import { getDeps, requireUser } from '@/server/kb/context';
import { handle, json, readJson } from '@/server/http/respond';
import { createOrganize, listUnconfirmedOrganize } from '@/server/kb/services/organize';
import { withDeadline } from '@/server/llm/deadline';

export const runtime = 'nodejs';
/** 整理走 bridge。maxDuration 与 deadlineAt 同为 15 分钟，不在 60s 或 90s 取消。 */
export const maxDuration = 900;

export const GET = handle(async (req: Request) => {
  const ctx = await requireUser(req, getDeps(req));
  return json(await listUnconfirmedOrganize(ctx));
});

export const POST = handle(async (req: Request) => {
  const startedAt = Date.now();
  const ctx = withDeadline(await requireUser(req, getDeps(req)), startedAt + maxDuration * 1000);
  return json(await createOrganize(ctx, await readJson(req)));
});
