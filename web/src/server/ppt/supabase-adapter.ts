import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getServiceClient, type Env } from '@/server/db/supabase';
import type { PptDownloadRow } from './download';

/** 把下载记录写到 ppt_project。查询带 user_id。filePresent 为 false 时 file_key 置空。 */
export async function savePptDownloadSupabase(
  db: SupabaseClient,
  row: PptDownloadRow,
): Promise<void> {
  const { error } = await db
    .from('ppt_project')
    .update({
      status: row.status,
      file_key: row.filePresent ? row.fileKey : null,
      file_expires_at: row.fileExpiresAt,
      download_url_expires_at: row.downloadUrlExpiresAt,
      link_reissue_date: row.linkReissueDate,
      link_reissue_count: row.linkReissueCount,
    })
    .eq('id', row.id)
    .eq('user_id', row.userId);
  if (error) throw new Error(`db error ${error.code ?? 'unknown'}`);
}

/** 配了 service_role 才写库。没有密钥时不建客户端。 */
export async function savePptDownloadIfConfigured(
  row: PptDownloadRow,
  env: Env = process.env,
): Promise<void> {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return;
  await savePptDownloadSupabase(getServiceClient(env), row);
}
