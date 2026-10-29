// POST /api/internal/bridge/jobs/{id}/complete。body 为 { ok, result | error }。不进 openapi。
import { bridgeDeps, handleBridgeComplete } from '../../../http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type P = { params: Promise<{ id: string }> };

export async function POST(req: Request, ctx: P, hint?: unknown): Promise<Response> {
  const { id } = await ctx.params;
  return handleBridgeComplete(req, id, bridgeDeps(hint));
}
