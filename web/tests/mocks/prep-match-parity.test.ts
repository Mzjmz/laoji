/**
 * POST /job-cards/{id}/match 的 MSW 与 generateMatch 的 requireReady 对齐。
 * analyze_status 不是 ready 时 409，details.reason=not_ready。ready 与脱敏进行中不变。
 * 不改服务端，不改 MatchView / CardStage。
 */
import { describe, expect, it } from 'vitest';
import { request } from '@/lib/api/client';
import { ApiError } from '@/lib/errors';
import type { PrepCard } from '@/lib/prep/types';
import { mockPrep } from '@/mocks/fe-a-prep';

const MISSING = '99999999-9999-4999-8999-999999999999';

type AnalyzeStatus = NonNullable<PrepCard['analyze_status']>;

const NOT_READY: AnalyzeStatus[] = ['none', 'generating', 'partial', 'failed'];

function phaseOf(status: AnalyzeStatus): NonNullable<PrepCard['phase']> {
  if (status === 'generating') return 'running';
  if (status === 'partial') return 'awaiting_retry';
  if (status === 'failed') return 'failed';
  return 'done';
}

function seed(status: AnalyzeStatus, over: Partial<PrepCard> = {}) {
  return mockPrep.seed({ analyze_status: status, phase: phaseOf(status), ...over });
}

async function match(id: string, scenario?: string) {
  return request<PrepCard>('post', '/job-cards/{jobCardId}/match', {
    params: { jobCardId: id },
    headers: scenario ? { 'x-mock-scenario': scenario } : undefined,
  });
}

async function rejected(id: string, scenario?: string) {
  try {
    await match(id, scenario);
  } catch (e) {
    if (e instanceof ApiError) return e;
    throw e;
  }
  throw new Error('expected error');
}

async function listed(id: string) {
  const body = await request<{ items: PrepCard[] }>('get', '/job-cards');
  const card = body.items.find((item) => item.id === id);
  if (!card) throw new Error(`missing ${id}`);
  return card;
}

async function pollReady(id: string) {
  let card!: PrepCard;
  for (let i = 0; i < 12; i++) {
    card = await request<PrepCard>('get', '/job-cards/{jobCardId}', { params: { jobCardId: id } });
    if (card.analyze_status === 'ready' && card.phase === 'done') return card;
  }
  return card;
}

describe('POST /match 在未完成时补 reason=not_ready', () => {
  it('AC-09-3 analyze_status 不是 ready 时 409，details.reason=not_ready，卡和配额不动', async () => {
    for (const status of NOT_READY) {
      const card = seed(status);
      const denied = await rejected(card.id!);
      expect(denied.status).toBe(409);
      expect(denied.code).toBe('STATE_CONFLICT');
      expect(denied.body).toEqual({
        code: 'STATE_CONFLICT',
        message: 'STATE_CONFLICT',
        details: { reason: 'not_ready' },
        request_id: 'mock',
      });
      const row = await listed(card.id!);
      expect(row.analyze_status).toBe(status);
      expect(row.phase).toBe(phaseOf(status));
      expect(mockPrep.quota()).toMatchObject({ used: 0, reserved: 0 });
      expect(mockPrep.reservation(card.id!)).toBeNull();
      expect(mockPrep.events()).toEqual([]);
    }
  });

  it('未完成时脱敏场景仍先返回 not_ready；不存在的卡是 404', async () => {
    const pending = seed('none', { notice: 'pending' });
    const early = await rejected(pending.id!, 'redacting');
    expect(early.status).toBe(409);
    expect(early.details).toEqual({ reason: 'not_ready' });
    expect((await listed(pending.id!)).analyze_status).toBe('none');
    expect(mockPrep.reservation(pending.id!)).toBeNull();

    const missing = await rejected(MISSING);
    expect(missing.status).toBe(404);
    expect(missing.code).toBe('NOT_FOUND');
    expect(missing.details).toEqual({});
  });

  it('ready 仍 202，轮询到 ready 后结算 1 次', async () => {
    const card = seed('ready');
    const accepted = await match(card.id!);
    expect(accepted.analyze_status).toBe('generating');
    expect(accepted.phase).toBe('running');
    expect(mockPrep.quota()).toMatchObject({ used: 0, reserved: 1 });
    const done = await pollReady(card.id!);
    expect(done.analyze_status).toBe('ready');
    expect(done.phase).toBe('done');
    expect(done.step_status).toEqual({ breakdown: 'ok', match: 'ok', plan: 'ok' });
    expect(mockPrep.quota()).toMatchObject({ used: 1, reserved: 0 });
    expect(mockPrep.reservation(card.id!)?.status).toBe('settled');
  });

  it('ready 的脱敏进行中仍是 reason=redacting，不计次', async () => {
    const held = seed('ready', { notice: 'pending' });
    const byNotice = await rejected(held.id!);
    expect(byNotice.status).toBe(409);
    expect(byNotice.code).toBe('STATE_CONFLICT');
    expect(byNotice.details).toEqual({ reason: 'redacting' });
    expect((await listed(held.id!)).analyze_status).toBe('ready');
    expect(mockPrep.quota()).toMatchObject({ used: 0, reserved: 0 });
    expect(mockPrep.reservation(held.id!)).toBeNull();

    const flagged = seed('ready');
    const byHeader = await rejected(flagged.id!, 'redacting');
    expect(byHeader.status).toBe(409);
    expect(byHeader.details).toEqual({ reason: 'redacting' });
    expect((await listed(flagged.id!)).analyze_status).toBe('ready');
    expect((await listed(flagged.id!)).phase).toBe('done');
    expect(mockPrep.reservation(flagged.id!)).toBeNull();
    expect(mockPrep.events()).toEqual([]);
  });

  it('ready 且正在跑仍是 TASK_IN_PROGRESS；额度已满仍是 QUOTA_EXCEEDED', async () => {
    const running = seed('ready', { phase: 'running' });
    const busy = await rejected(running.id!);
    expect(busy.status).toBe(409);
    expect(busy.code).toBe('TASK_IN_PROGRESS');
    expect(busy.details).toEqual({ phase: 'running' });
    expect((await listed(running.id!)).analyze_status).toBe('ready');
    expect(mockPrep.reservation(running.id!)).toBeNull();

    mockPrep.setQuota({ used: 10, limit: 10 });
    const full = seed('ready');
    const blocked = await rejected(full.id!);
    expect(blocked.status).toBe(429);
    expect(blocked.code).toBe('QUOTA_EXCEEDED');
    expect(blocked.details).toMatchObject({ key: 'jobprep_daily' });
    expect((await listed(full.id!)).analyze_status).toBe('ready');
    expect(mockPrep.quota()).toMatchObject({ used: 10, reserved: 0 });
    expect(mockPrep.reservation(full.id!)).toBeNull();
  });
});
