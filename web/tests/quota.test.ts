import { describe, expect, it } from 'vitest';
import { request } from '@/lib/api/client';
import { STUB } from '@/mocks/fixtures';

describe('GET /quota', () => {
  it('mock 与 fixtures 含 organize_daily', async () => {
    const fixture = STUB.getQuota?.items?.find((i) => i.key === 'organize_daily');
    expect(fixture).toMatchObject({
      key: 'organize_daily',
      used: 4,
      reserved: 0,
      limit: 30,
      remaining: 26,
    });
    const q = await request<{
      items: {
        key?: string;
        used?: number;
        reserved?: number;
        limit?: number;
        remaining?: number;
      }[];
    }>('get', '/quota');
    expect(q.items.find((i) => i.key === 'organize_daily')).toEqual(fixture);
  });

  it('mock 与 fixtures 含 ppt_daily、export_daily，字段对齐 quota schema', async () => {
    const expected = [
      { key: 'ppt_daily', used: 1, reserved: 0, limit: 3, remaining: 2, warn80: false },
      { key: 'export_daily', used: 1, reserved: 0, limit: 5, remaining: 4, warn80: false },
    ];
    const q = await request<{
      items: {
        key?: string;
        used?: number;
        reserved?: number;
        limit?: number;
        remaining?: number;
        warn80?: boolean;
      }[];
    }>('get', '/quota');
    for (const item of expected) {
      const fixture = STUB.getQuota?.items?.find((i) => i.key === item.key);
      expect(fixture).toEqual(item);
      expect(fixture?.remaining).toBe(item.limit - (item.used + item.reserved));
      expect(q.items.find((i) => i.key === item.key)).toEqual(fixture);
    }
  });
});
