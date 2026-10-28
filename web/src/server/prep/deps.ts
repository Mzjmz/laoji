import 'server-only';
import { getServiceClient, getUserClient } from '@/server/db/supabase';
import { SupabaseJobCardRepo } from './repo/supabase';
import type { JobCardRepo } from './repo/types';

export interface PrepDeps {
  repo: JobCardRepo;
}

let injected: PrepDeps | null = null;

/** 测试注入。传入 null 恢复生产装配。 */
export function setPrepDeps(deps: PrepDeps | null): void {
  injected = deps;
}

/**
 * 有请求时用受 RLS 约束的用户客户端，否则用 service_role。
 * 仓库查询仍显式带 user_id。
 */
export function getPrepDeps(req?: Request): PrepDeps {
  if (injected) return injected;
  const db = req ? getUserClient(req) : getServiceClient();
  return { repo: new SupabaseJobCardRepo(db) };
}
