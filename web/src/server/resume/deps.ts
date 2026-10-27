import 'server-only';
// BE-6 依赖装配：生产用 Supabase，测试用 setResumeDeps 注入替身
import { sweepParseFailedOriginals, sweepStaleRedactPending } from './cleanup';
import { textParser } from './pdf-parser';
import type { PipelineDeps } from './upload-pipeline';
import { readSkipFromEnv } from './redact';
import { makeLogger } from './safe-log';
import { supabaseFileRepo, supabaseStorage } from './supabase-adapter';

let injected: PipelineDeps | null = null;
export function setResumeDeps(d: PipelineDeps | null): void {
  injected = d;
}
export async function getResumeDeps(): Promise<PipelineDeps> {
  if (injected) return injected;
  // service_role 只走统一客户端，本文件不调用 createClient
  const { getServiceClient } = await import('@/server/db/supabase');
  const db = getServiceClient(process.env);
  return {
    repo: supabaseFileRepo(db),
    storage: supabaseStorage(db),
    parser: textParser,
    log: makeLogger(),
    newKey: (userId) => `${userId}/${crypto.randomUUID()}`,
    redactSkip: readSkipFromEnv(),
  };
}

/** 每日清理入口（cron 路由归 L1，直接调用本函数） */
export async function runResumeDailyCleanup(now = new Date()): Promise<{ swept: number }> {
  const deps = await getResumeDeps();
  const pending = await sweepStaleRedactPending(deps, now);
  const parseFailed = await sweepParseFailedOriginals(deps, now);
  return { swept: pending + parseFailed };
}
