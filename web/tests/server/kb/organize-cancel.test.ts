/** 只能取消当前用户仍在排队或执行的整理任务。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/v1/organize/cancel/route';
import { MemoryBridgeRepo } from '@/server/bridge/repo';
import { setCancelBridgeRepo } from '@/server/bridge/owned';
import { setDeps } from '@/server/kb/context';
import { MockEmbedder } from '@/server/kb/embed';
import { MockLlm } from '@/server/kb/llm';
import { MemoryRepo } from '@/server/kb/repo/memory';
import { memCtx, OTHER, UID } from './helpers';
import { call, TOKEN } from './route-helpers';

describe('POST /organize/cancel', () => {
  beforeEach(() => {
    setCancelBridgeRepo(null);
    const repo = new MemoryRepo();
    memCtx(repo);
    setDeps({
      repo,
      clock: { now: () => new Date('2026-10-28T02:00:00Z') },
      embedder: new MockEmbedder(),
      llm: new MockLlm(),
      tokens: { verify: async (token) => (token === TOKEN ? UID : null) },
      rateLimit: async () => ({ ok: true, retryAfterSec: 0 }),
    });
    vi.stubEnv('APP_ENV', 'dev');
    vi.stubEnv('VERCEL_ENV', '');
  });
  afterEach(() => {
    setCancelBridgeRepo(null);
    setDeps(null);
    vi.unstubAllEnvs();
  });

  it('取消自己的整理，别人的整理和岗位任务还在，再次取消 409', async () => {
    const jobs = new MemoryBridgeRepo();
    const mine = await jobs.enqueue({
      idempotency_key: `u:${UID}:k:organize:mine`,
      kind: 'organize',
      payload_redacted: { scene: 'organize' },
    });
    const foreign = await jobs.enqueue({
      idempotency_key: `u:${OTHER}:k:organize:other`,
      kind: 'organize',
      payload_redacted: { scene: 'organize' },
    });
    const card = await jobs.enqueue({
      idempotency_key: `u:${UID}:c:card:s:1:prep`,
      kind: 'jobprep',
      payload_redacted: { scene: 'job_analyze' },
    });
    setCancelBridgeRepo(jobs);
    const first = await call(POST, 'POST');
    expect(first.status).toBe(202);
    expect(first.body).toEqual({ stopped: true });
    expect((await jobs.get(mine.id))?.status).toBe('cancelled');
    expect((await jobs.get(foreign.id))?.status).toBe('queued');
    expect((await jobs.get(card.id))?.status).toBe('queued');
    const second = await call(POST, 'POST');
    expect(second.status).toBe(409);
    expect(second.body).toMatchObject({
      code: 'STATE_CONFLICT',
      message: '已取消',
      details: { reason: 'cancelled' },
    });
  });
});
