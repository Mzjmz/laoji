import '@/server/kb/deps';
// TODO(0009): POST 带上限时依赖 entry_insert_capped RPC（迁移 0009），0009 合并前本路由先别合。
import { getDeps, requireUser } from '@/server/kb/context';
import { handle, json, readJson } from '@/server/http/respond';
import { createEntry, listEntries } from '@/server/kb/services/entries';

export const runtime = 'nodejs';
export const GET = handle(async (req: Request) =>
  json(await listEntries(await requireUser(req, getDeps(req)), new URL(req.url).searchParams)),
);
export const POST = handle(async (req: Request) => {
  const ctx = await requireUser(req, getDeps(req));
  return json(await createEntry(ctx, await readJson(req)), 201);
});
