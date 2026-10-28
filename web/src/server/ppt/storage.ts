import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getServiceClient, type Env } from '@/server/db/supabase';
import { isNonProdAppEnv } from '@/server/testConfig/env';

/** 0006 私有桶。第一段目录是 user_id，对应 storage.foldername(name)[1] = auth.uid()。 */
export const PPT_BUCKET = 'ppt';

export const PPTX_MIME =
  'application/vnd.openxmlformats-officedocument.presentationml.presentation';

/** `{user_id}/{project_id}.pptx`。同一项目反复生成覆盖这一份。 */
export function pptObjectKey(userId: string, projectId: string): string {
  return `${userId}/${projectId}.pptx`;
}

export interface PptStorage {
  put(key: string, body: Uint8Array, mime: string): Promise<void>;
}

/** 仿 resume/supabase-adapter 的 supabaseStorage。错误只留短句，不带驱动原文。 */
export function supabasePptStorage(db: SupabaseClient, bucket = PPT_BUCKET): PptStorage {
  return {
    async put(key, body, mime) {
      const r = await db.storage
        .from(bucket)
        .upload(key, body, { contentType: mime, upsert: true });
      if (r.error) throw new Error('storage put failed');
    },
  };
}

let injected: PptStorage | null = null;

/** 测试注入假 storage。传入 null 则按环境解析。 */
export function setPptStorage(storage: PptStorage | null): void {
  injected = storage;
}

/**
 * 注入优先。配齐 SUPABASE_URL 与 SERVICE_ROLE_KEY 时连 ppt 桶。
 * isNonProdAppEnv 且没有密钥时返回 null，调用方把字节留在内存。
 * 生产缺密钥抛错，生成不能在没有对象的情况下成功。
 */
export function getPptStorage(env: Env = process.env): PptStorage | null {
  if (injected) return injected;
  if (env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY) {
    return supabasePptStorage(getServiceClient(env));
  }
  if (isNonProdAppEnv(env)) return null;
  const missing = env.SUPABASE_URL ? 'SUPABASE_SERVICE_ROLE_KEY' : 'SUPABASE_URL';
  throw new Error(`supabase env missing: ${missing}`);
}
