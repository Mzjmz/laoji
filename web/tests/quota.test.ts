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
});
