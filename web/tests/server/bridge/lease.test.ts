import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';
import {
  BRIDGE_LEASE_SECONDS,
  BRIDGE_MAX_ATTEMPTS,
  BRIDGE_WORKER_JOB_LIMIT_MS,
  MemoryBridgeRepo,
  SupabaseBridgeRepo,
} from '@/server/bridge/repo';
// worker 的单任务上限。repo.ts 的 BRIDGE_WORKER_JOB_LIMIT_MS 是它的镜像，两边必须一致。
import { JOB_LIMIT_MS } from '../../../../tools/bridge-worker/worker.mjs';

describe('bridge lease', () => {
  it('租约长过 worker 单任务上限加两分钟', () => {
    expect(BRIDGE_WORKER_JOB_LIMIT_MS).toBe(JOB_LIMIT_MS);
    expect(BRIDGE_LEASE_SECONDS * 1000).toBeGreaterThan(JOB_LIMIT_MS + 120_000);
    expect(BRIDGE_LEASE_SECONDS).toBe(1080);
  });

  it('领取时把 1080 秒租约传给 bridge_claim', async () => {
    const rpc = vi.fn(async () => ({ data: null, error: null }));
    const repo = new SupabaseBridgeRepo({ rpc } as unknown as SupabaseClient);
    await expect(repo.claim('w1')).resolves.toBeNull();
    expect(rpc).toHaveBeenCalledWith('bridge_claim', {
      worker: 'w1',
      lease_seconds: 1080,
      max_attempts: BRIDGE_MAX_ATTEMPTS,
    });
  });

  it('内存仓库跑满 15 分钟后仍能 complete', async () => {
    let t = Date.parse('2026-11-09T12:00:00.000Z');
    const repo = new MemoryBridgeRepo(() => new Date(t));
    const job = await repo.enqueue({
      idempotency_key: 'lease-long',
      kind: 'chat',
      payload_redacted: { messages: [] },
    });
    const claimed = await repo.claim('w1');
    expect(claimed?.id).toBe(job.id);
    expect(Date.parse(claimed?.claim_expires_at ?? '') - t).toBe(1080 * 1000);
    t += 184_000;
    expect(await repo.claim('w2')).toBeNull();
    t += JOB_LIMIT_MS - 184_000 - 60_000;
    const done = await repo.complete({
      id: job.id,
      worker: 'w1',
      ok: true,
      result: { text: 'ok' },
      error: null,
    });
    expect(done?.status).toBe('succeeded');
  });

  it('worker 崩溃后不在租约内被重领，到总时限置为 timeout', async () => {
    let t = Date.parse('2026-11-09T12:00:00.000Z');
    const repo = new MemoryBridgeRepo(() => new Date(t));
    const job = await repo.enqueue({
      idempotency_key: 'lease-crash',
      kind: 'organize',
      payload_redacted: { text: 'x' },
    });
    expect((await repo.claim('w1'))?.attempts).toBe(1);
    t += JOB_LIMIT_MS - 1;
    expect(await repo.claim('w2')).toBeNull();
    t += 2;
    expect(await repo.claim('w2')).toBeNull();
    const seen = await repo.enqueue({
      idempotency_key: 'lease-crash',
      kind: 'organize',
      payload_redacted: { text: 'x' },
    });
    expect(seen.id).toBe(job.id);
    expect(seen.status).toBe('failed');
    expect(seen.error).toBe('timeout');
  });
});
