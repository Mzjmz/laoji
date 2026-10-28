import '@/server/kb/deps';
import { handle, json, readJson } from '@/server/http/respond';
import { authed } from '@/server/prep/cards';
import { patchChecklist } from '@/server/prep/checklist';

type P = { params: Promise<{ jobCardId: string }> };
export const runtime = 'nodejs';

/** PATCH /job-cards/{jobCardId}/checklist。写 plan_json.checklist，不计次。 */
export const PATCH = handle(async (req: Request, { params }: P) => {
  const { ctx, db } = await authed(req);
  const { jobCardId } = await params;
  return json(await patchChecklist(ctx, db, jobCardId, await readJson(req)));
});
