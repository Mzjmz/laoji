/**
 * AC-16-6 AC-G-15：warn80 只在成功结算把 used 带到 max(1, floor(limit*0.8)) 时记一次。
 * 预留、失败释放不记。同一上海日不重复。次日再记。服务与 mock 同一条线。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { request } from '@/lib/api/client';
import { runOrganize } from '@/lib/knowledge/organize';
import { shouldLogWarn80, stickyWarn80, warn80Line } from '@/lib/quota-warn';
import { mockKnowledge } from '@/mocks/fe-b-knowledge';
import { mockPrep } from '@/mocks/prep/control';
import { cards, jobprepWarn80, noteJobprepSettle, openReservation, release } from '@/mocks/prep/state';
import { getQuota } from '@/server/kb/services/quota';
import { holdQuota, type QuotaKey } from '@/server/kb/services/quota-hold';
import { UID, err, memCtx } from './server/kb/helpers';

const DAY = '2026-10-28';
const NEXT = '2026-10-29';
const NEXT_AT = '2026-10-28T16:00:00Z';
const KEY: QuotaKey = 'qa_daily';

function lineOf(limit: number) {
  return Math.max(1, Math.floor((limit * 8) / 10));
}

describe('AC-16-6 AC-G-15 服务端结算一次记 warn80', () => {
  it.each([1, 5, 10])(
    'limit %i 预留与失败释放不记，结算到线只记一次，次日再记',
    async (limit) => {
      const at = lineOf(limit);
      const ctx = memCtx();
      ctx.repo.quotaOverrides.set(UID, { [KEY]: limit });
      if (at > 1) {
        ctx.repo.usage.set(`${UID}:${DAY}`, [{ key: KEY, used: at - 1, reserved: 0 }]);
      }

      const held = await holdQuota(ctx, KEY);
      expect((await getQuota(ctx)).items.find((item) => item.key === KEY)).toMatchObject({
        used: at - 1,
        reserved: 1,
        warn80: false,
      });
      expect(ctx.repo.warns.get(`${UID}:${DAY}`) ?? []).toEqual([]);

      await held.release();
      expect((await held.settle()).warn80).toBe(false);
      expect(ctx.repo.usage.get(`${UID}:${DAY}`)?.find((row) => row.key === KEY)).toMatchObject({
        used: at - 1,
        reserved: 0,
      });
      expect(ctx.repo.warns.get(`${UID}:${DAY}`) ?? []).toEqual([]);

      expect(await (await holdQuota(ctx, KEY)).settle()).toEqual({
        remaining: limit - at,
        warn80: true,
      });
      expect(ctx.repo.warns.get(`${UID}:${DAY}`)).toEqual([KEY]);

      if (at < limit) {
        expect((await (await holdQuota(ctx, KEY)).settle()).warn80).toBe(false);
        expect(ctx.repo.warns.get(`${UID}:${DAY}`)).toEqual([KEY]);
        expect((await getQuota(ctx)).items.find((item) => item.key === KEY)?.warn80).toBe(true);
      } else {
        expect(await err(holdQuota(ctx, KEY))).toMatchObject({ code: 'QUOTA_EXCEEDED' });
        expect(ctx.repo.warns.get(`${UID}:${DAY}`)).toEqual([KEY]);
      }

      const next = memCtx(ctx.repo);
      next.clock = { now: () => new Date(NEXT_AT) };
      for (let n = 1; n < at; n++) {
        expect((await (await holdQuota(next, KEY)).settle()).warn80).toBe(false);
      }
      expect((await (await holdQuota(next, KEY)).settle()).warn80).toBe(true);
      expect(ctx.repo.warns.get(`${UID}:${NEXT}`)).toEqual([KEY]);
      expect(ctx.repo.warns.get(`${UID}:${DAY}`)).toEqual([KEY]);
    },
  );
});

describe('AC-16-6 AC-G-15 mock 与结算口径一致', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('线：1→1，5→4，10→8；已记或 limit≤0 不再记', () => {
    expect([warn80Line(1), warn80Line(5), warn80Line(10), warn80Line(3)]).toEqual([1, 4, 8, 2]);
    expect(shouldLogWarn80(4, 5, false)).toBe(true);
    expect(shouldLogWarn80(4, 5, true)).toBe(false);
    expect(shouldLogWarn80(3, 5, false)).toBe(false);
    expect(shouldLogWarn80(1, 0, false)).toBe(false);
    expect(stickyWarn80(0, 0, true)).toBe(false);
    expect(stickyWarn80(0, 5, true)).toBe(true);
  });

  it.each([1, 5, 10])(
    'jobprep limit %i 预留与失败释放不记，结算到线只记一次，次日再记',
    async (limit) => {
      const at = lineOf(limit);
      mockPrep.setClock(() => Date.parse('2026-10-28T02:00:00Z'));
      mockPrep.setQuota({ used: at - 1, reserved: 0, limit });
      const card = mockPrep.seed();
      const rec = cards.get(card.id!);
      if (!rec) throw new Error('missing card');
      openReservation(rec);
      expect(jobprepWarn80()).toBe(false);
      expect(mockPrep.warnDays()).toEqual([]);
      const body = await request<{
        items: { key: string; used: number; reserved: number; warn80?: boolean }[];
      }>('get', '/quota');
      expect(body.items.find((item) => item.key === 'jobprep_daily')).toMatchObject({
        used: at - 1,
        reserved: 1,
        warn80: false,
      });
      release(rec, 'failed');
      expect(mockPrep.warnDays()).toEqual([]);
      expect(jobprepWarn80()).toBe(false);

      noteJobprepSettle();
      expect(mockPrep.warnDays()).toEqual([DAY]);
      expect(jobprepWarn80()).toBe(true);
      noteJobprepSettle();
      expect(mockPrep.warnDays()).toEqual([DAY]);

      mockPrep.setClock(() => Date.parse(NEXT_AT));
      noteJobprepSettle();
      expect(mockPrep.warnDays()).toEqual([DAY, NEXT]);
      expect(jobprepWarn80()).toBe(true);
    },
  );

  it('整理超时不记，到线只记一次，次日清空后再记', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-28T02:00:00Z'));
    mockKnowledge.reset();
    mockKnowledge.state.organizeUsed = 23;
    const denied = await fetch('http://localhost/api/v1/organize', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ source: { text: '段落 [mock:timeout]' } }),
    });
    expect(denied.status).toBe(504);
    expect(mockKnowledge.state.organizeUsed).toBe(23);
    expect(mockKnowledge.state.organizeWarnLogged).toBe(false);

    const crossed = await runOrganize({ source: { text: '一段' }, allow_split: false });
    expect(crossed).toMatchObject({ warn80: true, quota_remaining: 6 });
    const again = await runOrganize({ source: { text: '又一段' }, allow_split: false });
    expect(again).toMatchObject({ warn80: false, quota_remaining: 5 });
    expect(mockKnowledge.state.organizeWarnLogged).toBe(true);

    vi.setSystemTime(new Date(NEXT_AT));
    const rolled = await runOrganize({ source: { text: '次日' }, allow_split: false });
    expect(rolled).toMatchObject({ warn80: false, quota_remaining: 29 });
    expect(mockKnowledge.state.organizeUsed).toBe(1);
    expect(mockKnowledge.state.organizeWarnLogged).toBe(false);

    mockKnowledge.state.organizeUsed = 23;
    const next = await runOrganize({ source: { text: '次日到线' }, allow_split: false });
    expect(next).toMatchObject({ warn80: true, quota_remaining: 6 });
  });
});
