import '@/server/kb/deps';
import { guardExportIp, guardExportUser } from '@/server/export/guard';
import { getExport } from '@/server/export/service';
import { resolveExportPorts } from '@/server/export/runtime';
import { getDeps, requireUser } from '@/server/kb/context';
import { handle, json } from '@/server/http/respond';

type P = { params: Promise<{ exportId: string }> };

/** GET /exports/{exportId}：仅本人。ready（succeeded）带 24h 签名 URL；过期 410。 */
export const runtime = 'nodejs';
export const GET = handle(async (req: Request, { params }: P) => {
  await guardExportIp(req, 'get');
  const ctx = await requireUser(req, getDeps(req));
  await guardExportUser(ctx.userId, 'get');
  return json(await getExport(ctx, (await params).exportId, await resolveExportPorts()));
});
