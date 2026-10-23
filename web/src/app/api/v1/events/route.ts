import { getDeps, optionalUser } from '@/server/kb/context';
import { HttpError, handle, noContent, readJson } from '@/server/http/respond';
import { EVENTS_RATE, clientIp, trackEvents } from '@/server/kb/services/events';

export const runtime = 'nodejs';
export const POST = handle(async (req: Request) => {
  const deps = getDeps(req);
  const rl = await deps.rateLimit({ key: `events:ip:${clientIp(req)}`, ...EVENTS_RATE });
  if (!rl.ok) {
    throw new HttpError('RATE_LIMITED', '操作太频繁，请稍后再试', undefined, {
      'Retry-After': String(rl.retryAfterSec),
    });
  }
  const userId = await optionalUser(req, deps);
  await trackEvents(deps.repo, userId, await readJson(req));
  return noContent(202);
});
