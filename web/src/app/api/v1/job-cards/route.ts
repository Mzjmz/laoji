import '@/server/kb/deps';
import { handle, json, readJson } from '@/server/http/respond';
import { authed, createJobCard, listJobCards } from '@/server/prep/cards';

export const runtime = 'nodejs';

/** GET /job-cards。JobCardSummary 列表。 */
export const GET = handle(async (req: Request) => {
  const { ctx, db } = await authed(req);
  return json(await listJobCards(ctx, db, new URL(req.url).searchParams));
});

/** POST /job-cards。201。JD 过短是 400，details.field=jd_text。 */
export const POST = handle(async (req: Request) => {
  const { ctx, db, cardsMax, uploadEnabled } = await authed(req);
  return json(await createJobCard(ctx, db, await readJson(req), { cardsMax, uploadEnabled }), 201);
});
