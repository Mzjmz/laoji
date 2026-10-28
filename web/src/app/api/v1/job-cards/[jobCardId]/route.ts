import '@/server/kb/deps';
import { handle, json, noContent, readJson } from '@/server/http/respond';
import { authed, deleteJobCard, getJobCard, updateJobCard } from '@/server/prep/cards';

type P = { params: Promise<{ jobCardId: string }> };
export const runtime = 'nodejs';

/** GET /job-cards/{jobCardId}。 */
export const GET = handle(async (req: Request, { params }: P) => {
  const { ctx, db } = await authed(req);
  return json(await getJobCard(ctx, db, (await params).jobCardId));
});

/** DELETE /job-cards/{jobCardId}。204。只清本卡快照和解析。 */
export const DELETE = handle(async (req: Request, { params }: P) => {
  const { ctx, db } = await authed(req);
  await deleteJobCard(ctx, db, (await params).jobCardId);
  return noContent();
});

/** PATCH /job-cards/{jobCardId}。 */
export const PATCH = handle(async (req: Request, { params }: P) => {
  const { ctx, db, cardsMax, uploadEnabled } = await authed(req);
  return json(
    await updateJobCard(ctx, db, (await params).jobCardId, await readJson(req), {
      cardsMax,
      uploadEnabled,
    }),
  );
});
