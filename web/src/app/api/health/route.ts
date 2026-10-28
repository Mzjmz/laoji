// GET /api/health。匿名，不校验 Authorization。不进 /api/v1。
// deep=1 时一次轻量查库，失败 503。响应不含配置、环境变量或密钥。
import { healthResponse } from '@/server/health';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(req: Request): Promise<Response> {
  return healthResponse(req);
}
