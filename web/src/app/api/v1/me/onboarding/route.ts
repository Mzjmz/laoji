import '@/server/kb/deps';
import { getDeps, requireUser } from '@/server/kb/context';
import { handle, json, readJson } from '@/server/http/respond';
import { completeOnboarding } from '@/server/kb/services/onboarding';

export const runtime = 'nodejs';
export const POST = handle(async (req: Request) => {
  const ctx = await requireUser(req, getDeps(req));
  return json(await completeOnboarding(ctx, await readJson(req)));
});
