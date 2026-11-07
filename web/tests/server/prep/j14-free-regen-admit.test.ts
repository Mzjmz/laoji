/** 免费位的受理顺序：幂等、同卡互斥、熔断和频控都在领取之前。 */
import { describe, expect, it } from 'vitest';
import { clearRateLimitMemory } from '@/server/http/rate-limit';
import { assertJobprepRate, setBreakdownCircuitReader } from '@/server/prep/breakdown';
import { runPrepPipeline } from '@/server/prep/pipeline';
import { err, UID } from '../kb/helpers';
import {
  createCard,
  freeEvents,
  grant,
  install,
  seedReservation,
  usage,
  usePrepHooks,
} from './j14-free-regen-harness';

describe('J14 免费重新生成的受理', () => {
  usePrepHooks();

  it('并发两次只有一个赢家，输家 409，同一张卡不会并行跑两轮', async () => {
    const { repo, jobCards, provider, ctx, book } = install();
    const card = grant(jobCards, await createCard(jobCards));
    const settled = await Promise.allSettled([
      runPrepPipeline(ctx, card.id, 'c1'),
      runPrepPipeline(ctx, card.id, 'c2'),
    ]);
    const ok = settled.filter((item) => item.status === 'fulfilled');
    const bad = settled.filter((item) => item.status === 'rejected');
    expect(ok).toHaveLength(1);
    expect(bad).toHaveLength(1);
    expect((bad[0] as PromiseRejectedResult).reason).toMatchObject({
      code: 'TASK_IN_PROGRESS',
      status: 409,
    });
    expect(provider.calls.filter((call) => call.scene === 'job_analyze')).toHaveLength(1);
    expect(usage(repo)).toEqual({ used: 0, reserved: 0 });
    expect(book.rows).toHaveLength(0);
    expect(await jobCards.get(UID, card.id)).toMatchObject({
      j14_free_regen_used: true,
      j14_free_pending: false,
      analyze_status: 'ready',
    });
    expect(freeEvents(repo, card.id)).toEqual([
      expect.objectContaining({ props: { job_card_id: card.id } }),
    ]);
    const body = (ok[0] as PromiseFulfilledResult<Record<string, unknown>>).value;
    expect('j14_free_pending' in body).toBe(false);
  });

  it('相同幂等键复用原预留，不进入免费路径', async () => {
    const { repo, jobCards, provider, ctx, book } = install();
    const card = grant(jobCards, await createCard(jobCards));
    seedReservation(book, card.id, 'same', 'running');
    const out = await runPrepPipeline(ctx, card.id, 'same');
    expect(out.id).toBe(card.id);
    expect(provider.calls).toHaveLength(0);
    expect(freeEvents(repo)).toHaveLength(0);
    expect(usage(repo)).toEqual({ used: 0, reserved: 0 });
    expect(book.rows).toHaveLength(1);
    expect(await jobCards.get(UID, card.id)).toMatchObject({
      j14_free_pending: true,
      j14_free_regen_used: false,
    });
  });

  it('进行中或熔断、频控拒绝时不消耗免费位', async () => {
    const { repo, jobCards, provider, ctx, book } = install();
    const running = grant(jobCards, await createCard(jobCards));
    seedReservation(book, running.id, 't1', 'running');
    expect(await err(runPrepPipeline(ctx, running.id, 't2'))).toMatchObject({
      code: 'TASK_IN_PROGRESS',
      status: 409,
    });

    const generating = grant(jobCards, await createCard(jobCards));
    const stored = jobCards.rows.get(generating.id);
    if (!stored) throw new Error('missing');
    stored.analyze_status = 'generating';
    expect(await err(runPrepPipeline(ctx, generating.id, 't3'))).toMatchObject({
      code: 'TASK_IN_PROGRESS',
      status: 409,
    });

    const closed = grant(jobCards, await createCard(jobCards));
    setBreakdownCircuitReader(async () => ({
      circuit_enabled: true,
      daily_budget_usd: 1,
      spent_usd: 1,
    }));
    expect(await err(runPrepPipeline(ctx, closed.id, 't4'))).toMatchObject({
      code: 'AI_CIRCUIT_OPEN',
      status: 503,
    });
    setBreakdownCircuitReader(null);

    const limited = grant(jobCards, await createCard(jobCards));
    await assertJobprepRate(UID);
    await assertJobprepRate(UID);
    expect(await err(runPrepPipeline(ctx, limited.id, 't5'))).toMatchObject({
      code: 'RATE_LIMITED',
      status: 429,
    });

    expect(provider.calls).toHaveLength(0);
    expect(freeEvents(repo)).toHaveLength(0);
    for (const id of [running.id, generating.id, closed.id, limited.id]) {
      expect(await jobCards.get(UID, id)).toMatchObject({
        j14_free_pending: true,
        j14_free_regen_used: false,
      });
    }
  });

  it('缺卡、跨用户和软删不领取，普通重传和仅 failed 仍计 1 次', async () => {
    const { repo, jobCards, ctx, book } = install();
    const missing = await err(runPrepPipeline(ctx, crypto.randomUUID(), 'gone'));
    expect(missing).toMatchObject({ code: 'NOT_FOUND', status: 404 });
    expect(usage(repo)).toEqual({ used: 0, reserved: 0 });
    expect(book.rows).toEqual([
      expect.objectContaining({ task_id: 'gone', status: 'released', release_reason: 'failed' }),
    ]);

    const card = await createCard(jobCards);
    jobCards.writeEdit(UID, card.id, {
      title: card.title,
      company: card.company,
      jd_text: card.jd_text,
      jd_file_id: card.jd_file_id,
      resume_file_id: card.resume_file_id,
      resume_snapshot: '熟悉 Hive 与指标口径，做过离线链路。',
      self_intro: card.self_intro,
      stale: card.stale,
      updated_at: card.updated_at,
      redact_status: 'ok',
      redact_fail_reason: null,
    });
    const counted = await runPrepPipeline(ctx, card.id, 'ordinary');
    expect(counted).toMatchObject({ analyze_status: 'ready', j14_free_regen_used: false });
    expect(usage(repo)).toEqual({ used: 1, reserved: 0 });
    expect(book.rows.find((row) => row.task_id === 'ordinary')).toMatchObject({
      status: 'settled',
    });
    expect(freeEvents(repo)).toHaveLength(0);
    expect((await jobCards.get(UID, card.id))?.j14_free_pending).toBe(false);

    clearRateLimitMemory();
    const failedOnly = await createCard(jobCards);
    jobCards.writeEdit(UID, failedOnly.id, {
      title: failedOnly.title,
      company: failedOnly.company,
      jd_text: failedOnly.jd_text,
      jd_file_id: failedOnly.jd_file_id,
      resume_file_id: failedOnly.resume_file_id,
      resume_snapshot: '熟悉 Hive 与指标口径，做过离线链路。',
      self_intro: failedOnly.self_intro,
      stale: failedOnly.stale,
      updated_at: failedOnly.updated_at,
      redact_status: 'failed',
      redact_fail_reason: 'timeout',
    });
    await runPrepPipeline(ctx, failedOnly.id, 'still-paid');
    expect(usage(repo)).toEqual({ used: 2, reserved: 0 });
    expect(await jobCards.get(UID, failedOnly.id)).toMatchObject({
      j14_free_pending: false,
      j14_free_regen_used: false,
    });
    expect(freeEvents(repo)).toHaveLength(0);

    const owned = grant(jobCards, await createCard(jobCards));
    const foreign = await err(runPrepPipeline({ ...ctx, userId: 'other-user' }, owned.id, 'x'));
    expect(foreign).toMatchObject({ code: 'NOT_FOUND', status: 404 });
    await jobCards.delete(UID, owned.id);
    expect(await err(runPrepPipeline(ctx, owned.id, 'deleted'))).toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
    });
    expect(jobCards.rows.get(owned.id)).toMatchObject({
      j14_free_pending: true,
      j14_free_regen_used: false,
    });
    expect(freeEvents(repo, owned.id)).toHaveLength(0);
  });
});
