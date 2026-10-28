import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { UniqueViolation } from '../types';

/** 共享 helper（原 repo/supabase.ts 1–59 行），按资源拆出的各 Repo 类共用。 */
export type R<T> = { data: T | null; error: { code?: string; message?: string } | null };
export const ENTRY_COLS =
  'id,user_id,space_id,category_id,title,question,key_points,content_md,tags,difficulty,source_type,source_ref_id,status,embedding_status,version,created_at,updated_at,deleted_at';
export const PROFILE_COLS =
  'id,email,nickname,avatar_url,avatar_file_id,target_roles,onboarded,status,created_at';

/** 错误只带 code，不带原文（开发规范 §8）；23505 唯一冲突转 UniqueViolation。 */
export function check<T>(r: R<T>): T | null {
  if (r.error) {
    if (r.error.code === '23505') throw new UniqueViolation();
    throw new Error(`db error ${r.error.code ?? 'unknown'}`);
  }
  return r.data;
}
export function must<T>(r: R<T>): T {
  const d = check(r);
  if (d === null) throw new Error('db error no_data');
  return d;
}
/** PostgREST or() 里的值加双引号转义，防注入。 */
export const q = (v: string) => `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/** public_config 60 秒缓存（含 feature_questions_enabled），进程级；读写方法在 C2b。 */
export const CONFIG_TTL_MS = 60_000;
export type ConfigCache = { at: number; cfg: Record<string, unknown>; questions: boolean };
let configCache: ConfigCache | null = null;
/** 同一进程内并发未命中只回源一次（GET /config/public 会并行读 cfg 与 questions）。 */
let configInflight: Promise<ConfigCache> | null = null;
export const getConfigInflight = (): Promise<ConfigCache> | null => configInflight;
export function setConfigInflight(p: Promise<ConfigCache> | null): void {
  configInflight = p;
}
export const getConfigCache = (): ConfigCache | null => configCache;
export function setConfigCache(c: ConfigCache | null): void {
  configCache = c;
}
export function resetConfigCache(): void {
  configCache = null;
  configInflight = null;
}

/**
 * Supabase 实现基类：user 客户端（RLS，本人数据）+ service 客户端（仅 service_role 可读的表）。
 * 本人数据的查询仍显式带 user_id 条件，与 RLS 双保险。
 */
export abstract class SupabaseBase {
  constructor(
    protected readonly userDb: SupabaseClient | null,
    protected readonly svc: SupabaseClient,
    protected readonly now: () => number = Date.now,
  ) {}

  protected get db(): SupabaseClient {
    if (!this.userDb) throw new Error('user client required');
    return this.userDb;
  }

  /** 向量状态：有用户客户端走 RLS；cron 无 JWT 时走 service_role，调用处仍带 user_id。 */
  protected embedDb(): SupabaseClient {
    return this.userDb ?? this.svc;
  }
}
