import '@/server/kb/deps';
import { getDeps, requireUser } from '@/server/kb/context';
import { handle, noContent, readJson } from '@/server/http/respond';
import { setFeedback } from '@/server/kb/services/messages';

type P = { params: Promise<{ messageId: string }> };
export const runtime = 'nodejs';

export const PUT = handle(async (req: Request, { params }: P) => {
  const ctx = await requireUser(req, getDeps(req));
  await setFeedback(ctx, (await params).messageId, await readJson(req));
  return noContent();
});
