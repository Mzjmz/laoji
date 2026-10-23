import 'server-only';
import { HttpError } from '@/server/http/respond';
import { rateLimit } from '@/server/http/rate-limit';
import { clientIp } from '@/server/kb/services/events';

/** 导出没有单独的 openapi 限流数字。POST 更紧，GET 留给轮询。固定窗口走 rateLimit。 */
export const EXPORT_RATE = {
  post: { ip: { limit: 30, windowSec: 60 }, user: { limit: 10, windowSec: 60 } },
  get: { ip: { limit: 120, windowSec: 60 }, user: { limit: 60, windowSec: 60 } },
} as const;

const limited = (retryAfterSec: number) =>
  new HttpError('RATE_LIMITED', '操作太频繁，请稍后再试', undefined, {
    'Retry-After': String(retryAfterSec),
  });

export async function guardExportIp(req: Request, kind: keyof typeof EXPORT_RATE): Promise<void> {
  const hit = await rateLimit({
    key: `exports:${kind}:ip:${clientIp(req)}`,
    ...EXPORT_RATE[kind].ip,
  });
  if (!hit.ok) throw limited(hit.retryAfterSec);
}

export async function guardExportUser(
  userId: string,
  kind: keyof typeof EXPORT_RATE,
): Promise<void> {
  const hit = await rateLimit({
    key: `exports:${kind}:user:${userId}`,
    ...EXPORT_RATE[kind].user,
  });
  if (!hit.ok) throw limited(hit.retryAfterSec);
}
