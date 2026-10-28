import 'server-only';
// F04：service_role 硬删软删超过 30 天的 entry → category → space。不新增表、列或 RPC。
// 每批最多 500，本轮按批删完。某一类抛错只记 cron_failed。有子行的空间不删，避免级联。
import type { SupabaseClient } from '@supabase/supabase-js';
import { getServiceClient } from '@/server/db/supabase';
import { getDeps } from '@/server/kb/context';
import { MemoryRepo } from '@/server/kb/repo/memory';
import type { Repo } from '@/server/kb/repo/types';

const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const BATCH = 500;
const MAX_BATCHES = 200;
const PAGE = 1000;

export const PURGE_KINDS = ['entry', 'category', 'space'] as const;
export type PurgeKind = (typeof PURGE_KINDS)[number];
export interface PurgeJobStatus {
  name: PurgeKind;
  ok: boolean;
  swept: number;
}
export interface PurgeResult {
  swept: number;
  jobs: PurgeJobStatus[];
}
export interface PurgeStore {
  listExpired(kind: PurgeKind, cutoffIso: string, limit: number): Promise<string[]>;
  /** 只删仍无外键牵连的 id。被挡住的行留下，不算失败。 */
  deleteIds(kind: PurgeKind, ids: string[]): Promise<number>;
}
interface CatLink {
  id: string;
  parent_id: string | null;
}

function isMemoryRepo(repo: Repo): repo is MemoryRepo {
  const bag = repo as Partial<MemoryRepo>;
  return Array.isArray(bag.entries) && Array.isArray(bag.categories) && Array.isArray(bag.spaces);
}
function dbError(code: string | undefined): Error {
  return new Error(`db error ${code ?? 'unknown'}`);
}
function logFailed(kind: PurgeKind, err: unknown): void {
  const message = err instanceof Error ? err.message : '';
  const error =
    /^db error [\w-]+$/.test(message) || /^supabase env missing: [A-Z0-9_]+$/.test(message)
      ? message
      : err instanceof Error
        ? err.name
        : 'error';
  console.error(
    JSON.stringify({
      event: 'cron_failed',
      job: `purge_soft_deleted:${kind}`.slice(0, 64),
      error: error.slice(0, 64),
    }),
  );
}

/** 去掉仍有条目、或仍有未一起删除的子分类的分类。子分类排在父分类前。 */
function categoryDeleteIds(
  expired: readonly CatLink[],
  blockedByEntry: ReadonlySet<string>,
  children: readonly CatLink[],
): string[] {
  const drop = new Set(expired.map((row) => row.id).filter((id) => !blockedByEntry.has(id)));
  let changed = true;
  while (changed) {
    changed = false;
    for (const child of children) {
      if (!child.parent_id || !drop.has(child.parent_id) || drop.has(child.id)) continue;
      drop.delete(child.parent_id);
      changed = true;
    }
  }
  const first: string[] = [];
  const rest: string[] = [];
  for (const row of expired) {
    if (!drop.has(row.id)) continue;
    (row.parent_id && drop.has(row.parent_id) ? first : rest).push(row.id);
  }
  return [...first, ...rest];
}

async function purgeKind(store: PurgeStore, kind: PurgeKind, cutoffIso: string): Promise<number> {
  let swept = 0;
  for (let batch = 0; batch < MAX_BATCHES; batch++) {
    const ids = await store.listExpired(kind, cutoffIso, BATCH);
    if (ids.length === 0) return swept;
    const deleted = await store.deleteIds(kind, ids);
    swept += deleted;
    if (ids.length < BATCH || deleted === 0) return swept;
  }
  throw new Error('db error batch_cap');
}

export async function purgeSoftDeleted(now: Date, store: PurgeStore): Promise<PurgeResult> {
  const cutoffIso = new Date(now.getTime() - RETENTION_MS).toISOString();
  const jobs: PurgeJobStatus[] = [];
  for (const kind of PURGE_KINDS) {
    try {
      jobs.push({ name: kind, ok: true, swept: await purgeKind(store, kind, cutoffIso) });
    } catch (err) {
      logFailed(kind, err);
      jobs.push({ name: kind, ok: false, swept: 0 });
    }
  }
  return { swept: jobs.reduce((sum, job) => sum + job.swept, 0), jobs };
}

function expiredIds(
  rows: { id: string; deleted_at: string | null }[],
  cutoffIso: string,
  limit: number,
): string[] {
  const cutoff = Date.parse(cutoffIso);
  return rows
    .filter((row) => {
      const at = row.deleted_at ? Date.parse(row.deleted_at) : Number.NaN;
      return Number.isFinite(at) && at < cutoff;
    })
    .sort(
      (a, b) => (a.deleted_at ?? '').localeCompare(b.deleted_at ?? '') || a.id.localeCompare(b.id),
    )
    .slice(0, limit)
    .map((row) => row.id);
}

export function memoryPurgeStore(repo: MemoryRepo): PurgeStore {
  const bag = (kind: PurgeKind) =>
    kind === 'entry' ? repo.entries : kind === 'category' ? repo.categories : repo.spaces;
  return {
    async listExpired(kind, cutoffIso, limit) {
      return expiredIds(bag(kind), cutoffIso, limit);
    },
    async deleteIds(kind, ids) {
      const wanted = new Set(ids);
      if (kind === 'entry') {
        const before = repo.entries.length;
        repo.entries = repo.entries.filter((row) => !wanted.has(row.id));
        repo.embeddings = repo.embeddings.filter((row) => !wanted.has(row.entry_id));
        for (const id of wanted) repo.embeddingRetry.delete(id);
        return before - repo.entries.length;
      }
      if (kind === 'category') {
        const expired = repo.categories.filter((row) => wanted.has(row.id));
        const blocked = new Set(
          repo.entries.filter((row) => wanted.has(row.category_id)).map((row) => row.category_id),
        );
        const children = repo.categories.filter(
          (row) => row.parent_id && wanted.has(row.parent_id),
        );
        const drop = new Set(categoryDeleteIds(expired, blocked, children));
        const before = repo.categories.length;
        repo.categories = repo.categories.filter((row) => !drop.has(row.id));
        return before - repo.categories.length;
      }
      const blocked = new Set<string>();
      for (const row of repo.categories) if (wanted.has(row.space_id)) blocked.add(row.space_id);
      for (const row of repo.entries) if (wanted.has(row.space_id)) blocked.add(row.space_id);
      const before = repo.spaces.length;
      repo.spaces = repo.spaces.filter((row) => !wanted.has(row.id) || blocked.has(row.id));
      return before - repo.spaces.length;
    },
  };
}

function asRows(data: unknown): Record<string, unknown>[] {
  return Array.isArray(data) ? (data as Record<string, unknown>[]) : [];
}

async function referencing(db: SupabaseClient, table: string, column: string, ids: string[]) {
  const found = new Set<string>();
  if (!ids.length) return found;
  for (let from = 0; from < PAGE * 100; from += PAGE) {
    const res = await db
      .from(table)
      .select(column)
      .in(column, ids)
      .range(from, from + PAGE - 1);
    if (res.error) throw dbError(res.error.code);
    const page = asRows(res.data);
    for (const row of page) if (typeof row[column] === 'string') found.add(row[column]);
    if (page.length < PAGE) return found;
  }
  throw new Error('db error page_cap');
}

async function hardDelete(db: SupabaseClient, table: PurgeKind, ids: string[]): Promise<number> {
  if (!ids.length) return 0;
  const batch = await db.from(table).delete().in('id', ids).select('id');
  if (!batch.error) return asRows(batch.data).length;
  if (batch.error.code !== '23503') throw dbError(batch.error.code);
  let swept = 0;
  for (const id of ids) {
    const one = await db.from(table).delete().eq('id', id).select('id');
    if (one.error?.code === '23503') continue;
    if (one.error) throw dbError(one.error.code);
    swept += asRows(one.data).length;
  }
  return swept;
}

function servicePurgeStore(db: SupabaseClient): PurgeStore {
  return {
    async listExpired(kind, cutoffIso, limit) {
      const res = await db
        .from(kind)
        .select('id')
        .lt('deleted_at', cutoffIso)
        .order('deleted_at', { ascending: true })
        .order('id', { ascending: true })
        .limit(limit);
      if (res.error) throw dbError(res.error.code);
      return asRows(res.data).map((row) => {
        if (typeof row.id !== 'string' || !row.id) throw new Error('db error bad_id');
        return row.id;
      });
    },
    async deleteIds(kind, ids) {
      let targets = ids;
      if (kind === 'space') {
        const [categories, entries] = await Promise.all([
          referencing(db, 'category', 'space_id', ids),
          referencing(db, 'entry', 'space_id', ids),
        ]);
        targets = ids.filter((id) => !categories.has(id) && !entries.has(id));
        if (!targets.length) return 0;
        // export_job.space_id 无级联，行本身不软删。先解开引用再删空间。
        const cleared = await db
          .from('export_job')
          .update({ space_id: null })
          .in('space_id', targets);
        if (cleared.error) throw dbError(cleared.error.code);
      }
      return hardDelete(db, kind, targets);
    },
  };
}

export async function runPurgeSoftDeleted(now = new Date()): Promise<PurgeResult> {
  const repo = getDeps().repo;
  const store = isMemoryRepo(repo) ? memoryPurgeStore(repo) : servicePurgeStore(getServiceClient());
  return purgeSoftDeleted(now, store);
}
