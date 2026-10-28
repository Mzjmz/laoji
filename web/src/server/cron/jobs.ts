import 'server-only';
// 任务名 → 已合并的清扫函数。路由只查这张表，不在这里做鉴权。
import { runDailySweeps } from '@/server/cron/daily';
import { runPurgeSoftDeleted } from '@/server/cron/purge';
import { getServiceClient } from '@/server/db/supabase';
import { getDeps } from '@/server/kb/context';
import type { Ctx } from '@/server/kb/context';
import { selectForDailyReembed, writeEntryEmbedding } from '@/server/kb/embed';
import { ENTRY_COLS } from '@/server/kb/repo/supabase/base';
import type { EntryRow, Repo } from '@/server/kb/repo/types';
import { runResumeDailyCleanup } from '@/server/resume';

export interface CronJobStatus {
  name: string;
  ok: boolean;
  swept: number;
}
export type CronSweep = () => Promise<{ swept: number; jobs?: CronJobStatus[] }>;

/** 每种状态各取这么多，避免大量 pending 把 failed 挤掉。 */
const REEMBED_EACH = 50;

/** 选条目 selectForDailyReembed，写入 writeEntryEmbedding。内存读 entries；无 JWT 时 service_role 列队。 */
export async function runDailyReembed(): Promise<{ swept: number }> {
  const deps = getDeps();
  const picked = selectForDailyReembed(await loadRows(deps.repo));
  let swept = 0;
  for (const entry of picked) {
    await writeEntryEmbedding(ctxFor(deps, entry.user_id), entry);
    swept += 1;
  }
  return { swept };
}

function ctxFor(deps: ReturnType<typeof getDeps>, userId: string): Ctx {
  return {
    repo: deps.repo,
    clock: deps.clock,
    userId,
    embedder: deps.embedder,
    llm: deps.llm,
    rateLimit: deps.rateLimit,
  };
}

async function loadRows(repo: Repo): Promise<EntryRow[]> {
  const bag = repo as { entries?: EntryRow[] };
  if (Array.isArray(bag.entries)) return bag.entries;
  return rowsFromService();
}

async function rowsFromService(): Promise<EntryRow[]> {
  const svc = getServiceClient();
  const load = async (status: 'pending' | 'failed') => {
    const r = await svc
      .from('entry')
      .select(ENTRY_COLS)
      .eq('embedding_status', status)
      .is('deleted_at', null)
      .order('updated_at', { ascending: true })
      .limit(REEMBED_EACH);
    if (r.error) throw new Error(`db error ${r.error.code ?? 'unknown'}`);
    return (r.data ?? []) as EntryRow[];
  };
  const [pending, failed] = await Promise.all([load('pending'), load('failed')]);
  return [...pending, ...failed];
}

/** delete_originals 一次跑原文件、PPT、导出，彼此隔离。cleanup_parse_failed 仍只清简历。reembed 走每日补跑。 */
export const CRON_JOBS: Record<string, CronSweep> = {
  delete_originals: () => runDailySweeps(),
  cleanup_parse_failed: () => runResumeDailyCleanup(),
  reembed: () => runDailyReembed(),
  purge_soft_deleted: () => runPurgeSoftDeleted(),
};
