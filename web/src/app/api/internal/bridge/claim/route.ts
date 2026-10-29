// POST /api/internal/bridge/claim。生产 404 且不读令牌。有任务返回 JSON，没有则 204。不进 openapi。
import { bridgeDeps, handleBridgeClaim } from '../http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function POST(req: Request, hint?: unknown): Promise<Response> {
  return handleBridgeClaim(req, bridgeDeps(hint));
}
