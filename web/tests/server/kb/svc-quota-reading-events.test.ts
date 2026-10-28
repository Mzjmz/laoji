/**
 * Q26-02：quota_hit、quota_warn、reading_session_create。
 * props 恰为附录 D 白名单字段。埋点失败不改变 429、结算或会话。
 * quota_warn 与 quota_warn_log 同一去重：同一用户、同一键、同一上海日至多一次。
 */
import { describe, expect, it, vi } from 'vitest';
import { EVENT_WHITELIST, filterEventProps } from '@/server/kb/events/whitelist';
import { createConversation } from '@/server/kb/services/conversations';
import { holdQuota, type QuotaKey } from '@/server/kb/services/quota-hold';
import { UID, err, memCtx } from './helpers';

const DAY = '2026-10-28';

function events(ctx: ReturnType<typeof memCtx>, name: string) {
  return ctx.repo.events.filter((event) => event.name === name);
}

function seed(key: QuotaKey, limit: number, used = 0, reserved = 0) {
  const ctx = memCtx();
  ctx.repo.quotaOverrides.set(UID, { [key]: limit });
  if (used !== 0 || reserved !== 0) {
    ctx.repo.usage.set(`${UID}:${DAY}`, [{ key, used, reserved }]);
  }
  return ctx;
}

describe('quota_hit quota_warn reading_session_create', () => {
  it('quota_hit 在 QUOTA_EXCEEDED 时写入，props 恰为 key、used、limit', async () => {
    expect([...EVENT_WHITELIST.quota_hit.props]).toEqual(['key', 'used', 'limit']);
    expect(filterEventProps('quota_hit', { key: 'qa_daily', used: 1 }, 'client')).toBeNull();
    const ctx = seed('qa_daily', 5, 3, 2);
    const denied = await err(holdQuota(ctx, 'qa_daily'));
    expect(denied).toMatchObject({
      code: 'QUOTA_EXCEEDED',
      status: 429,
      details: { key: 'qa_daily', limit: 5, remaining: 0 },
    });
    expect(events(ctx, 'quota_hit').map((event) => event.props)).toEqual([
      { key: 'qa_daily', used: 3, limit: 5 },
    ]);
    expect(events(ctx, 'quota_warn')).toEqual([]);
  });

  it('预留被拒绝时仍写 quota_hit，埋点失败仍返回 QUOTA_EXCEEDED', async () => {
    const raced = seed('organize_daily', 4, 1, 0);
    vi.spyOn(raced.repo, 'reserveQuota').mockResolvedValue(false);
    expect((await err(holdQuota(raced, 'organize_daily'))).code).toBe('QUOTA_EXCEEDED');
    expect(events(raced, 'quota_hit').map((event) => event.props)).toEqual([
      { key: 'organize_daily', used: 1, limit: 4 },
    ]);

    const broken = seed('ppt_daily', 1, 1, 0);
    vi.spyOn(broken.repo, 'insertEvents').mockRejectedValue(new Error('event down'));
    expect(await err(holdQuota(broken, 'ppt_daily'))).toMatchObject({
      code: 'QUOTA_EXCEEDED',
      status: 429,
    });
  });

  it('quota_warn 仅在 warn80 为真时写一次，重复结算与释放不再写', async () => {
    expect([...EVENT_WHITELIST.quota_warn.props]).toEqual(['key', 'used', 'limit']);
    const ctx = seed('qa_daily', 5, 3, 0);
    const hold = await holdQuota(ctx, 'qa_daily');
    expect(await hold.settle()).toEqual({ remaining: 1, warn80: true });
    expect(await hold.settle()).toEqual({ remaining: 1, warn80: true });
    expect(events(ctx, 'quota_warn').map((event) => event.props)).toEqual([
      { key: 'qa_daily', used: 4, limit: 5 },
    ]);

    expect(await (await holdQuota(ctx, 'qa_daily')).settle()).toEqual({
      remaining: 0,
      warn80: false,
    });
    expect(events(ctx, 'quota_warn')).toHaveLength(1);

    const quiet = seed('organize_daily', 5, 0, 0);
    const open = await holdQuota(quiet, 'organize_daily');
    await open.release();
    expect(quiet.repo.events).toEqual([]);
    expect((await (await holdQuota(quiet, 'organize_daily')).settle()).warn80).toBe(false);
    expect(events(quiet, 'quota_warn')).toEqual([]);
  });

  it('同一上海日另一键可再记，次日同一键可再记，埋点失败仍返回结算', async () => {
    const ctx = seed('qa_daily', 5, 3, 0);
    ctx.repo.quotaOverrides.set(UID, { qa_daily: 5, ppt_daily: 5 });
    await (await holdQuota(ctx, 'qa_daily')).settle();
    ctx.repo.usage.get(`${UID}:${DAY}`)?.push({ key: 'ppt_daily', used: 3, reserved: 0 });
    expect((await (await holdQuota(ctx, 'ppt_daily')).settle()).warn80).toBe(true);
    expect(events(ctx, 'quota_warn').map((event) => event.props)).toEqual([
      { key: 'qa_daily', used: 4, limit: 5 },
      { key: 'ppt_daily', used: 4, limit: 5 },
    ]);

    const next = memCtx(ctx.repo);
    next.clock = { now: () => new Date('2026-10-28T16:00:00Z') };
    next.repo.quotaOverrides.set(UID, { qa_daily: 1 });
    expect((await (await holdQuota(next, 'qa_daily')).settle()).warn80).toBe(true);
    expect(events(ctx, 'quota_warn').map((event) => event.props)).toEqual([
      { key: 'qa_daily', used: 4, limit: 5 },
      { key: 'ppt_daily', used: 4, limit: 5 },
      { key: 'qa_daily', used: 1, limit: 1 },
    ]);

    const broken = seed('questions_daily', 5, 3, 0);
    vi.spyOn(broken.repo, 'insertEvents').mockRejectedValue(new Error('event down'));
    expect(await (await holdQuota(broken, 'questions_daily')).settle()).toEqual({
      remaining: 1,
      warn80: true,
    });
  });

  it('reading 创建成功写 reading_session_create，props 恰为 has_file', async () => {
    expect([...EVENT_WHITELIST.reading_session_create.props]).toEqual(['has_file']);
    const ctx = memCtx();
    const plain = await createConversation(ctx, { type: 'reading', book_title: '活着' });
    expect(plain).toMatchObject({ type: 'reading', book_title: '活着' });
    const withFile = await createConversation(ctx, {
      type: 'reading',
      book_title: '活着',
      has_file: true,
    });
    expect(withFile.book_title).toBe('活着');
    await createConversation(ctx, { type: 'chat' });
    await createConversation(ctx, { type: 'qa', use_kb: true });
    expect(events(ctx, 'reading_session_create').map((event) => event.props)).toEqual([
      { has_file: false },
      { has_file: true },
    ]);
    expect(JSON.stringify(ctx.repo.events)).not.toContain('活着');

    expect((await err(createConversation(ctx, { type: 'reading' }))).code).toBe('VALIDATION_ERROR');
    expect(events(ctx, 'reading_session_create')).toHaveLength(2);

    const broken = memCtx();
    vi.spyOn(broken.repo, 'insertEvents').mockRejectedValue(new Error('event down'));
    const kept = await createConversation(broken, {
      type: 'reading',
      book_title: '围城',
      has_file: true,
    });
    expect(kept).toMatchObject({ type: 'reading', book_title: '围城' });
    expect(broken.repo.events).toEqual([]);
  });
});
