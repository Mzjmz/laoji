import { getServiceClient } from '@/server/db/supabase';
import { HttpError } from '@/server/http/respond';
import { SupabaseBridgeRepo, type BridgeRepo } from './repo';

const cancelSlot: { repo: BridgeRepo | null } = { repo: null };

/** 测试注入。生产用 service role，与入队是同一张表。 */
export function setCancelBridgeRepo(repo: BridgeRepo | null): void {
  cancelSlot.repo = repo;
}

export function cancelBridgeRepo(): BridgeRepo {
  return cancelSlot.repo ?? new SupabaseBridgeRepo(getServiceClient());
}

export function ownerPrefix(userId: string, jobCardId: string): string {
  return `u:${userId}:c:${jobCardId}:`;
}

export function organizePrefix(userId: string): string {
  return `u:${userId}:k:organize:`;
}

/** 只取消这个前缀下仍在排队或执行的任务。没有可取消的返回 409。 */
export async function cancelOwnedBridgeJobs(repo: BridgeRepo, prefix: string): Promise<void> {
  const open = (await repo.listByPrefix(prefix)).filter(
    (row) => row.status === 'queued' || row.status === 'running',
  );
  if (open.length === 0) throw new HttpError('STATE_CONFLICT', '已取消', { reason: 'cancelled' });
  for (const row of open) {
    const next = await repo.cancel(row.id);
    if (next?.status !== 'cancelled') {
      throw new HttpError('STATE_CONFLICT', '已取消', { reason: 'cancelled' });
    }
  }
}
