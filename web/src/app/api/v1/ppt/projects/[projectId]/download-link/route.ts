import '@/server/kb/deps';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getDeps, requireUser } from '@/server/kb/context';
import { getServiceClient, getUserClient } from '@/server/db/supabase';
import { handle, HttpError, json, notFound } from '@/server/http/respond';
import {
  createPptStorageSigner,
  pptDownloadClient,
  pptDownloadDb,
  PptDownloadDb,
  reissuePptDownloadLink,
  requireOwnedPptDownload,
  type PptDownloadRow,
} from '@/server/ppt/download';
import { SupabasePptProjectRepo } from '@/server/ppt/repo-supabase';
import { isNonProdAppEnv } from '@/server/testConfig/env';

type P = { params: Promise<{ projectId: string }> };

export const runtime = 'nodejs';

const REISSUE_COLS = 'link_reissue_date,link_reissue_count';

function storageMode(env: NodeJS.ProcessEnv): boolean {
  return env.PPT_REPO === 'supabase' || !isNonProdAppEnv(env);
}

function storageConfigMissing(env: NodeJS.ProcessEnv): boolean {
  return pptDownloadClient() == null && (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY);
}

function clientOf(env: NodeJS.ProcessEnv): SupabaseClient {
  if (storageConfigMissing(env)) {
    throw new HttpError('INTERNAL_ERROR', '服务暂时不可用，请稍后再试');
  }
  return (pptDownloadClient() ?? getServiceClient(env)) as SupabaseClient;
}

async function readReissue(client: SupabaseClient, userId: string, id: string) {
  const { data, error } = await client
    .from('ppt_project')
    .select(REISSUE_COLS)
    .eq('user_id', userId)
    .eq('id', id)
    .maybeSingle();
  if (error) throw new Error(`db error ${error.code ?? 'unknown'}`);
  const raw = (data ?? {}) as Record<string, unknown>;
  const date =
    typeof raw.link_reissue_date === 'string' ? raw.link_reissue_date.slice(0, 10) : null;
  const count = raw.link_reissue_count;
  return { date, count: typeof count === 'number' && count >= 0 ? count : 0 };
}

async function writeReissue(client: SupabaseClient, row: PptDownloadRow): Promise<void> {
  const { error } = await client
    .from('ppt_project')
    .update({ link_reissue_date: row.linkReissueDate, link_reissue_count: row.linkReissueCount })
    .eq('user_id', row.userId)
    .eq('id', row.id);
  if (error) throw new Error(`db error ${error.code ?? 'unknown'}`);
}

async function supabaseDownloadDb(client: SupabaseClient, userId: string, projectId: string) {
  const record = await new SupabasePptProjectRepo(client).get(userId, projectId);
  const db = new PptDownloadDb();
  if (!record) return { db, row: null as PptDownloadRow | null };
  const counts = await readReissue(client, userId, record.id);
  const row: PptDownloadRow = {
    id: record.id,
    userId: record.user_id,
    status: record.status,
    fileKey: record.file_key,
    filePresent: record.file_key !== null,
    fileExpiresAt: record.file_expires_at,
    downloadUrlExpiresAt: record.download_url_expires_at,
    linkReissueDate: counts.date,
    linkReissueCount: counts.count,
  };
  db.rows.set(row.id, row);
  return { db, row };
}

/** POST /ppt/projects/{id}/download-link。现签 10 分钟，不计 ppt_daily。 */
export const POST = handle(async (req: Request, { params }: P) => {
  const ctx = await requireUser(req, getDeps(req));
  const projectId = (await params).projectId;
  const env = process.env;
  if (!storageMode(env)) {
    const link = await reissuePptDownloadLink(
      ctx,
      pptDownloadDb(),
      projectId,
      env.PPT_DOWNLOAD_SIGN_SECRET ?? '',
    );
    return json(link);
  }
  if (env.PPT_REPO !== 'supabase') {
    const db = pptDownloadDb();
    requireOwnedPptDownload(db, ctx.userId, projectId);
    const client = clientOf(env);
    return json(
      await reissuePptDownloadLink(ctx, db, projectId, createPptStorageSigner(client, env)),
    );
  }
  if (storageConfigMissing(env)) {
    if (env.SUPABASE_URL && env.SUPABASE_ANON_KEY) {
      const visible = await supabaseDownloadDb(getUserClient(req, env), ctx.userId, projectId);
      if (!visible.row) throw notFound();
    } else {
      requireOwnedPptDownload(pptDownloadDb(), ctx.userId, projectId);
    }
    clientOf(env);
  }
  const client = clientOf(env);
  const signer = createPptStorageSigner(client, env);
  const loaded = await supabaseDownloadDb(client, ctx.userId, projectId);
  const link = await reissuePptDownloadLink(
    ctx,
    loaded.db,
    projectId,
    signer,
    undefined,
    loaded.row ? (row) => writeReissue(client, row) : undefined,
  );
  return json(link);
});
