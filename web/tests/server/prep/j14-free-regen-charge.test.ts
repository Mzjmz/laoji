/** 抢到免费位之后不预留、不结算。事件失败不回滚 flag，下一次按计次。 */
import { describe, expect, it } from 'vitest';
import { clearRateLimitMemory } from '@/server/http/rate-limit';
import { trackPrepEvent } from '@/server/kb/services/events';
import { runPrepPipeline } from '@/server/prep/pipeline';
import { err, UID } from '../kb/helpers';
import {
  createCard,
  DAY,
  freeEvents,
  grant,
  install,
  JD,
  usage,
  usePrepHooks,
} from './j14-free-regen-harness';

describe('J14 免费重新生成的计次', () => {
  usePrepHooks();

  it('第一次免费不预留不结算，第二次计 1 次且不再写免费事件', async () => {
    const { repo, jobCards, ctx, book } = install();
    const card = grant(jobCards, await createCard(jobCards));
    const first = await runPrepPipeline(ctx, card.id, 'free');
    expect(first).toMatchObject({
      analyze_status: 'ready',
      j14_free_regen_used: true,
      phase: 'done',
    });
    expect('j14_free_pending' in first).toBe(false);
    expect(usage(repo)).toEqual({ used: 0, reserved: 0 });
    expect(book.rows).toHaveLength(0);
    expect(freeEvents(repo, card.id)).toEqual([
      expect.objectContaining({ props: { job_card_id: card.id } }),
    ]);
    expect(Object.keys(freeEvents(repo, card.id)[0]?.props ?? {})).toEqual(['job_card_id']);

    clearRateLimitMemory();
    const second = await runPrepPipeline(ctx, card.id, 'paid');
    expect(second.j14_free_regen_used).toBe(true);
    expect(usage(repo)).toEqual({ used: 1, reserved: 0 });
    expect(book.rows).toEqual([expect.objectContaining({ task_id: 'paid', status: 'settled' })]);
    expect(freeEvents(repo, card.id)).toHaveLength(1);
    expect((await jobCards.get(UID, card.id))?.j14_free_pending).toBe(false);
  });

  it('事件写入失败时生成继续且 flag 不回滚，补写可以再插入，下一次不是免费', async () => {
    const { repo, jobCards, ctx, book } = install();
    const card = grant(jobCards, await createCard(jobCards));
    let thrown = false;
    const orig = repo.insertEvents.bind(repo);
    repo.insertEvents = async (rows) => {
      if (!thrown && rows.some((row) => row.name === 'j14_free_regen_used')) {
        thrown = true;
        throw new Error('event down');
      }
      await orig(rows);
    };
    const done = await runPrepPipeline(ctx, card.id, 'free');
    expect(done.analyze_status).toBe('ready');
    expect(thrown).toBe(true);
    expect(freeEvents(repo, card.id)).toHaveLength(0);
    expect(usage(repo)).toEqual({ used: 0, reserved: 0 });
    expect(await jobCards.get(UID, card.id)).toMatchObject({
      j14_free_regen_used: true,
      j14_free_pending: false,
    });

    await trackPrepEvent(repo, UID, 'j14_free_regen_used', { job_card_id: card.id, jd_text: JD });
    await trackPrepEvent(repo, UID, 'j14_free_regen_used', { job_card_id: card.id });
    expect(freeEvents(repo, card.id)).toHaveLength(2);
    for (const event of freeEvents(repo, card.id)) {
      expect(event.props).toEqual({ job_card_id: card.id });
    }

    clearRateLimitMemory();
    await runPrepPipeline(ctx, card.id, 'later');
    expect(usage(repo)).toEqual({ used: 1, reserved: 0 });
    expect(book.rows).toHaveLength(1);
    expect(freeEvents(repo, card.id)).toHaveLength(2);
  });

  it('日配额已用尽时免费仍成功，下一次 429 且不留下仍占额度的预留', async () => {
    const { repo, jobCards, ctx, book } = install();
    repo.usage.set(`${UID}:${DAY}`, [{ key: 'jobprep_daily', used: 10, reserved: 0 }]);
    const card = grant(jobCards, await createCard(jobCards));
    const done = await runPrepPipeline(ctx, card.id, 'free');
    expect(done.analyze_status).toBe('ready');
    expect(usage(repo)).toEqual({ used: 10, reserved: 0 });
    expect(book.rows).toHaveLength(0);
    expect(freeEvents(repo, card.id)).toHaveLength(1);

    const blocked = await err(runPrepPipeline(ctx, card.id, 'next'));
    expect(blocked).toMatchObject({ code: 'QUOTA_EXCEEDED', status: 429 });
    expect(usage(repo)).toEqual({ used: 10, reserved: 0 });
    expect(book.tally(UID, DAY, 'jobprep_daily')).toEqual({ used: 0, reserved: 0 });
    expect(book.rows).toEqual([
      expect.objectContaining({ task_id: 'next', status: 'released', release_reason: 'failed' }),
    ]);
    expect(freeEvents(repo, card.id)).toHaveLength(1);
  });

  it('awaiting_retry 只释放且 release_reason=user_regenerate，不插入替代预留，内存预扣也释放', async () => {
    const { repo, jobCards, ctx, book, setMode } = install();
    setMode('step2');
    const card = await createCard(jobCards);
    await runPrepPipeline(ctx, card.id, 't1');
    expect(usage(repo)).toEqual({ used: 0, reserved: 1 });
    expect(book.findActive('jobprep_daily', card.id)).toMatchObject({
      phase: 'awaiting_retry',
      task_id: 't1',
    });
    grant(jobCards, card);
    setMode('ok');
    const done = await runPrepPipeline(ctx, card.id, 't2');
    expect(done).toMatchObject({ analyze_status: 'ready', j14_free_regen_used: true });
    expect(book.rows).toEqual([
      expect.objectContaining({
        task_id: 't1',
        status: 'released',
        release_reason: 'user_regenerate',
      }),
    ]);
    expect(usage(repo)).toEqual({ used: 0, reserved: 0 });
    expect(freeEvents(repo, card.id)).toHaveLength(1);
  });

  it('免费路径步骤 1 失败不退回资格，步骤 2 失败不结算', async () => {
    const { repo, jobCards, ctx, book, setMode } = install();
    setMode('step1');
    const failed = grant(jobCards, await createCard(jobCards));
    const first = await runPrepPipeline(ctx, failed.id, 'step1');
    expect(first).toMatchObject({ analyze_status: 'failed', j14_free_regen_used: true });
    expect(usage(repo)).toEqual({ used: 0, reserved: 0 });
    expect(book.rows).toHaveLength(0);
    expect(freeEvents(repo, failed.id)).toHaveLength(1);
    expect((await jobCards.get(UID, failed.id))?.j14_free_pending).toBe(false);

    clearRateLimitMemory();
    setMode('step2');
    const partial = grant(jobCards, await createCard(jobCards));
    const second = await runPrepPipeline(ctx, partial.id, 'step2');
    expect(second).toMatchObject({
      analyze_status: 'partial',
      phase: 'awaiting_retry',
      step_status: { breakdown: 'ok', match: 'failed', plan: 'skipped' },
    });
    expect(usage(repo)).toEqual({ used: 0, reserved: 0 });
    expect(book.rows).toHaveLength(0);
    expect(await jobCards.get(UID, partial.id)).toMatchObject({
      j14_free_regen_used: true,
      j14_free_pending: false,
    });
  });
});
