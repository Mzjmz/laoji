import { pwaIconResponse } from '@/lib/pwa-icon';
import { isPwaIconPurpose, isPwaIconSize } from '@/lib/pwa';

export const runtime = 'nodejs';

type Ctx = { params: Promise<{ size: string; purpose: string }> };

export async function GET(_req: Request, ctx: Ctx): Promise<Response> {
  const { size, purpose } = await ctx.params;
  const parsed = Number(size);
  if (!isPwaIconSize(parsed) || !isPwaIconPurpose(purpose)) {
    return new Response(null, { status: 404 });
  }
  return pwaIconResponse(parsed, purpose);
}
