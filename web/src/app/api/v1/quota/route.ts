import '@/server/kb/deps';
import { getDeps, requireUser } from '@/server/kb/context';
import { handle, json } from '@/server/http/respond';
import { getQuota, quotaResponseSchema } from '@/server/kb/services/quota';

export const runtime = 'nodejs';
export const GET = handle(async (req: Request) =>
  json(quotaResponseSchema.parse(await getQuota(await requireUser(req, getDeps(req))))),
);
