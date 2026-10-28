import 'server-only';
// BE-6 Supabase(service_role) 适配器：用户表的查询/更新/删除显式带 user_id；
// 跨用户 pending 清扫带 created_at 上界。public_config 无 user_id/时间列，只按主键 key 读一行。禁止全表更新。
import type { SupabaseClient } from '@supabase/supabase-js';
import type { FileRepo, FileStorage, UploadFileRow } from './ports';

// 数据库客户端统一由 src/server/db/supabase.ts（后端开发3）提供，本文件只接收注入的 client
export const UPLOAD_BUCKET = 'uploads';

function must<T>(r: { data: T | null; error: { code?: string } | null }): T {
  if (r.error || r.data === null) throw new Error(`db error ${r.error?.code ?? 'no_data'}`); // 不带原文
  return r.data;
}

export function supabaseFileRepo(db: SupabaseClient): FileRepo {
  const t = () => db.from('upload_file');
  return {
    async getConfigBool(key) {
      const r = await db.from('public_config').select('value').eq('key', key).maybeSingle();
      if (r.error) throw new Error(`db error ${r.error.code}`);
      const v: unknown = (r.data as { value?: unknown } | null)?.value;
      return v === undefined || v === null ? true : String(v) === 'true';
    },
    async insertUploadFile(row) {
      return must(await t().insert(row).select('*').single()) as UploadFileRow;
    },
    async updateUploadFile(userId, id, patch) {
      return must(
        await t().update(patch).eq('id', id).eq('user_id', userId).select('*').single(),
      ) as UploadFileRow;
    },
    async getUploadFile(userId, id) {
      const r = await t().select('*').eq('id', id).eq('user_id', userId).maybeSingle();
      if (r.error) throw new Error(`db error ${r.error.code}`);
      return (r.data as UploadFileRow | null) ?? null;
    },
    async deleteUploadFileRow(userId, id) {
      const r = await t().delete().eq('id', id).eq('user_id', userId);
      if (r.error) throw new Error(`db error ${r.error.code}`);
    },
    async resumeDelete(userId, id) {
      const r = await db.rpc('resume_delete', { p_user: userId, p_file: id });
      if (r.error) throw new Error(`db error ${r.error.code}`);
      return r.data === true;
    },
    async findStalePending(cutoffIso, limit) {
      const r = await t()
        .select('*')
        .eq('purpose', 'resume')
        .eq('redact_status', 'pending')
        .lt('created_at', cutoffIso)
        .limit(limit);
      if (r.error) throw new Error(`db error ${r.error.code}`);
      return (r.data as UploadFileRow[]) ?? [];
    },
    async findParseFailedOriginals(cutoffIso, limit) {
      const r = await t()
        .select('*')
        .in('parse_status', ['failed', 'scanned_pdf'])
        .is('file_deleted_at', null)
        .lte('created_at', cutoffIso)
        .limit(limit);
      if (r.error) throw new Error(`db error ${r.error.code}`);
      return (r.data as UploadFileRow[]) ?? [];
    },
    async findRedactOkOriginals(cutoffIso, limit) {
      const r = await t()
        .select('*')
        .eq('purpose', 'resume')
        .eq('redact_status', 'ok')
        .is('file_deleted_at', null)
        .lte('created_at', cutoffIso)
        .limit(limit);
      if (r.error) throw new Error(`db error ${r.error.code}`);
      return (r.data as UploadFileRow[]) ?? [];
    },
    async insertEvent(e) {
      const r = await db.from('event').insert({ user_id: e.user_id, name: e.name, props: e.props });
      if (r.error) throw new Error(`db error ${r.error.code}`);
    },
  };
}

export function supabaseStorage(db: SupabaseClient, bucket = UPLOAD_BUCKET): FileStorage {
  return {
    async put(key, body, mime) {
      const r = await db.storage
        .from(bucket)
        .upload(key, body, { contentType: mime, upsert: false });
      if (r.error) throw new Error('storage put failed');
    },
    async remove(key) {
      const r = await db.storage.from(bucket).remove([key]);
      if (r.error) throw new Error('storage remove failed');
    },
  };
}
