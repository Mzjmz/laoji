import { afterEach, describe, expect, it, vi } from 'vitest';

import { SupabaseCoreRepo } from '@/server/kb/repo/supabase';
import { fake } from './supabase-fake';

const USER = '11111111-1111-4111-8111-111111111111';
const DAY = '2026-11-09';
const SCENES = ['qa_daily', 'organize_daily', 'ppt_daily'] as const;

/** 比较更新要非空数组才算写上。对象让每一次更新落空，读到的 reserved 一直大于 0。 */
function contendedRepo() {
  const svc = fake({ quota_usage: { data: { used: 1, reserved: 1 } } });
  return new SupabaseCoreRepo(null, svc.client);
}

describe('quota release exhaustion', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('释放重试耗尽不抛，调用方仍得到原来的错误', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const repo = contendedRepo();
    for (const scene of SCENES) {
      const original = new Error(`upstream ${scene}`);
      const caller = async () => {
        try {
          throw original;
        } catch (err) {
          await repo.releaseQuota(USER, scene, DAY);
          throw err;
        }
      };
      await expect(caller()).rejects.toBe(original);
    }
    expect(log).toHaveBeenCalledTimes(SCENES.length);
    for (const scene of SCENES) {
      expect(log).toHaveBeenCalledWith(
        JSON.stringify({
          code: 'QUOTA_RELEASE_EXHAUSTED',
          reservation_id: `${USER}:${DAY}:${scene}`,
          scene,
        }),
      );
    }
    const text = log.mock.calls.map((call) => String(call[0])).join('\n');
    expect(text).not.toContain('upstream');
    expect(text).not.toContain('service_role');
    expect(text).not.toContain('token');
  });
});
