import '@/server/kb/deps';
import { getDeps, requireUser } from '@/server/kb/context';
import { handle, json, noContent, readJson } from '@/server/http/respond';
import { deleteEntry, getEntry, updateEntry } from '@/server/kb/services/entries';

type P = { params: Promise<{ entryId: string }> };
export const runtime = 'nodejs';
export const GET = handle(async (req: Request, { params }: P) =>
  json(await getEntry(await requireUser(req, getDeps(req)), (await params).entryId)),
);
export const PATCH = handle(async (req: Request, { params }: P) => {
  const ctx = await requireUser(req, getDeps(req));
  return json(await updateEntry(ctx, (await params).entryId, await readJson(req)));
});
export const DELETE = handle(async (req: Request, { params }: P) => {
  const ctx = await requireUser(req, getDeps(req));
  await deleteEntry(ctx, (await params).entryId);
  return noContent();
});
