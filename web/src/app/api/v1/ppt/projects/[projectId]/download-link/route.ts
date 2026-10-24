import '@/server/kb/deps';
import { getDeps, requireUser } from '@/server/kb/context';
import { handle, json } from '@/server/http/respond';
import { pptDownloadDb, reissuePptDownloadLink } from '@/server/ppt/download';

type P = { params: Promise<{ projectId: string }> };

export const runtime = 'nodejs';

/** POST /ppt/projects/{id}/download-link。现签 10 分钟，不计 ppt_daily。 */
export const POST = handle(async (req: Request, { params }: P) => {
  const ctx = await requireUser(req, getDeps(req));
  const link = await reissuePptDownloadLink(
    ctx,
    pptDownloadDb(),
    (await params).projectId,
    process.env.PPT_DOWNLOAD_SIGN_SECRET ?? '',
  );
  return json(link);
});
