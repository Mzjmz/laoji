import '@/server/kb/deps';
import { cancelBridgeRepo, cancelOwnedBridgeJobs, organizePrefix } from '@/server/bridge/owned';
import { getDeps, requireUser } from '@/server/kb/context';
import { handle, json } from '@/server/http/respond';

export const runtime = 'nodejs';

/** POST /organize/cancel。只能取消自己的整理。已经取消返回 409。 */
export const POST = handle(async (req: Request) => {
  const ctx = await requireUser(req, getDeps(req));
  await cancelOwnedBridgeJobs(cancelBridgeRepo(), organizePrefix(ctx.userId));
  return json({ stopped: true }, 202);
});
