import '@/server/kb/deps';
import { handle, json, readJson } from '@/server/http/respond';
import { authed, getJobCard, updateJobCard } from '@/server/prep/cards';

type P = { params: Promise<{ jobCardId: string }> };
export const runtime = 'nodejs';

/** GET /job-cards/{jobCardId}。 */
export const GET = handle(async (req: Request, { params }: P) => {
  const { ctx, db } = await authed(req);
  return json(getJobCard(ctx, db, (await params).jobCardId));
});

/** PATCH /job-cards/{jobCardId}。 */
export const PATCH = handle(async (req: Request, { params }: P) => {
  const { ctx, db, cardsMax, uploadEnabled } = await authed(req);
  return json(
    updateJobCard(ctx, db, (await params).jobCardId, await readJson(req), {
      cardsMax,
      uploadEnabled,
    }),
  );
});
