/** 只能取消当前用户这张卡上仍在排队或执行的任务。再次取消返回 409。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/v1/job-cards/[jobCardId]/cancel/route';
import { MemoryBridgeRepo } from '@/server/bridge/repo';
import { setCancelBridgeRepo } from '@/server/bridge/owned';
import { setDeps } from '@/server/kb/context';
import { MockEmbedder } from '@/server/kb/embed';
import { MockLlm } from '@/server/kb/llm';
import { MemoryRepo } from '@/server/kb/repo/memory';
import { prepCardDb, setPrepCardDb } from '@/server/prep/cards';
import { memCtx, OTHER, UID } from '../kb/helpers';
import { call, TOKEN } from '../kb/route-helpers';

const JD = `负责离线数仓与指标口径。${'岗'.repeat(40)}`;

describe('POST /job-cards/{id}/cancel', () => {
  beforeEach(() => {
    setPrepCardDb(null);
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
    setPrepCardDb(null);
    setDeps(null);
    vi.unstubAllEnvs();
  });

  it('取消自己的排队和执行中任务，别人的任务还在，再次取消 409', async () => {
    const id = (await prepCardDb().repo.create({ user_id: UID, title: '数据开发', jd_text: JD })).id;
    const otherCard = crypto.randomUUID();
    let tick = Date.parse('2026-10-28T02:00:00.000Z');
    const jobs = new MemoryBridgeRepo(() => new Date(tick));
    const done = await jobs.enqueue({
      idempotency_key: `u:${UID}:c:${id}:s:3:done`,
      kind: 'jobprep',
      payload_redacted: { scene: 'job_plan' },
    });
    tick += 1000;
    const claimed = await jobs.claim('worker-b');
    if (claimed?.id !== done.id) throw new Error('claim order');
    await jobs.complete({
      id: done.id,
      worker: 'worker-b',
      ok: true,
      result: { content: 'ok' },
      error: null,
    });
    tick += 1000;
    const running = await jobs.enqueue({
      idempotency_key: `u:${UID}:c:${id}:s:2:run`,
      kind: 'jobprep',
      payload_redacted: { scene: 'job_match' },
    });
    tick += 1000;
    await jobs.claim('worker-a');
    const queued = await jobs.enqueue({
      idempotency_key: `u:${UID}:c:${id}:s:1:wait`,
      kind: 'jobprep',
      payload_redacted: { scene: 'job_analyze' },
    });
    tick += 1000;
    const foreign = await jobs.enqueue({
      idempotency_key: `u:${OTHER}:c:${id}:s:1:other`,
      kind: 'jobprep',
      payload_redacted: { scene: 'job_analyze' },
    });
    const elsewhere = await jobs.enqueue({
      idempotency_key: `u:${UID}:c:${otherCard}:s:1:else`,
      kind: 'jobprep',
      payload_redacted: { scene: 'job_analyze' },
    });
    setCancelBridgeRepo(jobs);
    const first = await call(POST, 'POST', { params: { jobCardId: id } });
    expect(first.status).toBe(202);
    expect(first.body?.id).toBe(id);
    expect((await jobs.get(running.id))?.status).toBe('cancelled');
    expect((await jobs.get(queued.id))?.status).toBe('cancelled');
    expect((await jobs.get(done.id))?.status).toBe('succeeded');
    expect((await jobs.get(foreign.id))?.status).toBe('queued');
    expect((await jobs.get(elsewhere.id))?.status).toBe('queued');
    const second = await call(POST, 'POST', { params: { jobCardId: id } });
    expect(second.status).toBe(409);
    expect(second.body).toMatchObject({
      code: 'STATE_CONFLICT',
      message: '已取消',
      details: { reason: 'cancelled' },
    });
  });

  it('没有这张卡返回 404，不取消任何任务', async () => {
    const jobs = new MemoryBridgeRepo();
    const row = await jobs.enqueue({
      idempotency_key: `u:${UID}:c:${crypto.randomUUID()}:s:1:x`,
      kind: 'jobprep',
      payload_redacted: { scene: 'job_analyze' },
    });
    setCancelBridgeRepo(jobs);
    const res = await call(POST, 'POST', { params: { jobCardId: crypto.randomUUID() } });
    expect(res.status).toBe(404);
    expect((await jobs.get(row.id))?.status).toBe('queued');
  });
});
