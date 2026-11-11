import '@/server/kb/deps';
import { cancelBridgeRepo, cancelOwnedBridgeJobs, ownerPrefix } from '@/server/bridge/owned';
import { handle, json } from '@/server/http/respond';
import { authed, getJobCard } from '@/server/prep/cards';

type P = { params: Promise<{ jobCardId: string }> };
export const runtime = 'nodejs';

/** POST /job-cards/{id}/cancel。只能取消自己的任务。已经取消返回 409。 */
export const POST = handle(async (req: Request, { params }: P) => {
  const { ctx, db } = await authed(req);
  const { jobCardId } = await params;
  await getJobCard(ctx, db, jobCardId);
  await cancelOwnedBridgeJobs(cancelBridgeRepo(), ownerPrefix(ctx.userId, jobCardId));
  return json(await getJobCard(ctx, db, jobCardId), 202);
});
