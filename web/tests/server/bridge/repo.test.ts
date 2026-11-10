import { describe, expect, it } from 'vitest';
import {
  BRIDGE_DETERMINISTIC_MAX_ATTEMPTS,
  BRIDGE_MAX_ATTEMPTS,
  BRIDGE_POLL_MAX_SECONDS,
  BRIDGE_POLL_MIN_SECONDS,
  BRIDGE_PURGE_MS,
  BRIDGE_TOTAL_LIMIT_MS,
  MemoryBridgeRepo,
  purgeBridgeJobs,
  type BridgeKind,
} from '@/server/bridge/repo';

// 这里测 0019 的租约机制，按 SQL 默认 lease_seconds=120 构造。服务端实际租约见 lease.test.ts。
const LEASE_SECONDS = 120;
const LEASE = LEASE_SECONDS * 1000;

function harness() {
  let t = Date.parse('2026-10-28T00:00:00.000Z');
  const repo = new MemoryBridgeRepo(() => new Date(t), LEASE_SECONDS);
  return {
    repo,
    advance(ms: number) {
      t += ms;
    },
    put: (key = 'k', payload: unknown = { text: 'hello' }, kind: BridgeKind = 'jobprep') =>
      repo.enqueue({ idempotency_key: key, kind, payload_redacted: payload }),
  };
}

describe('bridge repo', () => {
  it('并发领取只有一个赢家，租约到期后才能再领', async () => {
    const { repo, put, advance } = harness();
    const row = await put();
    const [a, b] = await Promise.all([repo.claim('w1'), repo.claim('w2')]);
    const winners = [a, b].filter((item) => item);
    expect(winners).toHaveLength(1);
    expect(winners[0]?.id).toBe(row.id);
    expect(winners[0]?.attempts).toBe(1);
    advance(LEASE - 1);
    expect(await repo.claim('w2')).toBeNull();
    advance(2);
    const second = await repo.claim('w2');
    expect(second?.id).toBe(row.id);
    expect(second?.claimed_by).toBe('w2');
    expect(second?.attempts).toBe(2);
  });

  it('第 3 次租约结束后置为 max_attempts，超过 15 分钟置为 timeout', async () => {
    const cap = harness();
    const capped = await cap.put();
    for (let n = 1; n <= BRIDGE_MAX_ATTEMPTS; n += 1) {
      if (n > 1) cap.advance(LEASE + 1);
      expect((await cap.repo.claim('w'))?.attempts).toBe(n);
    }
    cap.advance(LEASE + 1);
    expect(await cap.repo.claim('w')).toBeNull();
    const seen = await cap.put();
    expect(seen.id).toBe(capped.id);
    expect(seen.status).toBe('failed');
    expect(seen.error).toBe('max_attempts');
    expect(seen.attempts).toBe(3);
    const late = harness();
    const row = await late.put('late');
    late.advance(BRIDGE_TOTAL_LIMIT_MS);
    expect(await late.repo.claim('w')).toBeNull();
    const again = await late.put('late');
    expect(again.id).toBe(row.id);
    expect(again.error).toBe('timeout');
  });

  it('重复幂等键返回已有行，手机号邮箱身份证不入队', async () => {
    const { put } = harness();
    const first = await put('same', { text: 'one' });
    const second = await put('same', { text: '13800138000' });
    expect(second.id).toBe(first.id);
    expect(second.payload_redacted).toEqual({ text: 'one' });
    const cases: Array<['phone' | 'email' | 'idcard', unknown]> = [
      ['phone', { text: '13800138000' }],
      ['email', { text: 'a@b.com' }],
      ['idcard', { text: '310115199506121234' }],
    ];
    for (const [hit, payload] of cases) {
      await expect(put(`bad-${hit}`, payload, 'ppt')).rejects.toMatchObject({ hit });
      expect((await put(`bad-${hit}`, { text: 'clean' }, 'organize')).payload_redacted).toEqual({
        text: 'clean',
      });
    }
    await expect(put('bad-qa', { text: '13800138000' }, 'qa')).rejects.toMatchObject({
      hit: 'phone',
    });
    expect((await put('qa-ok', { text: 'clean' }, 'qa')).kind).toBe('qa');
    expect((await put('chat-ok', { text: 'clean' }, 'chat')).kind).toBe('chat');
  });

  it('满 24 小时清空正文，非持有者 complete 无效，取消后不能领取', async () => {
    const { repo, put, advance } = harness();
    const row = await put('body', { secret: 'keep' });
    expect((await repo.claim('other'))?.claimed_by).toBe('other');
    expect(
      await repo.complete({
        id: row.id,
        worker: 'w',
        ok: true,
        result: { secret: 'out' },
        error: null,
      }),
    ).toBeNull();
    expect(
      (
        await repo.complete({
          id: row.id,
          worker: 'other',
          ok: true,
          result: { secret: 'out' },
          error: null,
        })
      )?.status,
    ).toBe('succeeded');
    advance(BRIDGE_PURGE_MS - 1);
    expect(await repo.purge()).toBe(0);
    advance(1);
    expect(await repo.purge()).toBe(1);
    const old = await put('body', { secret: 'keep' });
    expect(old.payload_redacted).toBeNull();
    expect(old.result).toBeNull();
    expect(old.status).toBe('succeeded');
    expect(old.attempts).toBe(1);
    const det = harness();
    const detId = (await det.put('det')).id;
    const stop = (error: string) =>
      det.repo.complete({ id: detId, worker: 'w', ok: false, result: null, error });
    expect((await det.repo.claim('w'))?.attempts).toBe(1);
    expect((await stop('no_result'))?.status).toBe('queued');
    expect((await det.repo.claim('w'))?.attempts).toBe(2);
    expect((await stop('schema_failed'))?.status).toBe('failed');
    const retry = harness();
    const retryId = (await retry.put('retry3')).id;
    const again = (error: string) =>
      retry.repo.complete({ id: retryId, worker: 'w', ok: false, result: null, error });
    for (let n = 1; n <= 2; n += 1) {
      expect((await retry.repo.claim('w'))?.attempts).toBe(n);
      expect((await again('build_failed'))?.status).toBe('queued');
    }
    expect((await retry.repo.claim('w'))?.attempts).toBe(3);
    expect((await again('build_failed'))?.status).toBe('failed');
    expect(old.created_at).toBe(row.created_at);
    const cancelled = await put('c');
    expect((await repo.cancel(cancelled.id))?.status).toBe('cancelled');
    expect(await repo.claim('w')).toBeNull();
    expect(BRIDGE_POLL_MIN_SECONDS).toBe(5);
    expect(BRIDGE_POLL_MAX_SECONDS).toBe(15);
    expect(BRIDGE_DETERMINISTIC_MAX_ATTEMPTS).toBe(2);
    expect(await purgeBridgeJobs({ APP_ENV: 'dev' })).toBe(0);
    expect(
      await purgeBridgeJobs({
        APP_ENV: 'production',
        SUPABASE_URL: 'http://127.0.0.1:9',
        SUPABASE_SERVICE_ROLE_KEY: 'local-test-only',
      }),
    ).toBe(0);
  });
});
