import '@/server/kb/deps';
import { getDeps, optionalUser } from '@/server/kb/context';
import { HttpError, handle, noContent, readJson } from '@/server/http/respond';
import {
  EVENTS_RATE_IP,
  EVENTS_RATE_USER,
  clientIp,
  trackEvents,
} from '@/server/kb/services/events';

const limited = (retryAfterSec: number) =>
  new HttpError('RATE_LIMITED', '操作太频繁，请稍后再试', undefined, {
    'Retry-After': String(retryAfterSec),
  });

/** POST /events：允许匿名；每 IP 120 次/分钟，登录时另按用户 60 次/分钟，两者都要过（openapi 2.3.0）。 */
export const runtime = 'nodejs';
export const POST = handle(async (req: Request) => {
  const deps = getDeps(req);
  const ip = await deps.rateLimit({ key: `events:ip:${clientIp(req)}`, ...EVENTS_RATE_IP });
  if (!ip.ok) throw limited(ip.retryAfterSec);
  const userId = await optionalUser(req, deps);
  if (userId) {
    const u = await deps.rateLimit({ key: `events:user:${userId}`, ...EVENTS_RATE_USER });
    if (!u.ok) throw limited(u.retryAfterSec);
  }
  await trackEvents(deps.repo, userId, await readJson(req));
  return noContent(202);
});
