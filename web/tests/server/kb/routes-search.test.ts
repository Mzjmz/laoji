import { describe, expect, it } from 'vitest';
import * as searchR from '@/app/api/v1/search/route';
import { createEntry } from '@/server/kb/services/entries';
import { createCategory, createSpace } from '@/server/kb/services/spaces';
import { memCtx } from './helpers';
import { call, installMemDeps } from './route-helpers';

const st = installMemDeps();

describe('POST /search', () => {
  it('无 token 401；缺参 / 越界 / 非法 mode → 400', async () => {
    const anon = await call(searchR.POST, 'POST', { token: null, body: { query: 'a' } });
    expect(anon.status).toBe(401);
    expect(anon.body).toMatchObject({ code: 'UNAUTHORIZED' });
    expect((await call(searchR.POST, 'POST', { body: {} })).status).toBe(400);
    const limit = await call(searchR.POST, 'POST', { body: { query: 'a', limit: 21 } });
    expect(limit.body).toMatchObject({ code: 'VALIDATION_ERROR' });
    const mode = await call(searchR.POST, 'POST', { body: { query: 'a', mode: 'x' } });
    expect(mode.status).toBe(400);
  });

  it('200：列表口径，不含 content_md', async () => {
    const ctx = memCtx(st.repo);
    const sp = await createSpace(ctx, { name: 'S' });
    const cat = await createCategory(ctx, sp.id, { name: 'C' });
    await createEntry(ctx, {
      title: '检索词',
      category_id: cat.id,
      status: 'active',
      content_md: '正文',
    });
    const r = await call(searchR.POST, 'POST', { body: { query: '检索词' } });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      mode_used: 'hybrid',
      degraded: false,
      total: 1,
      has_more: false,
    });
    const items = r.body?.items as { entry: Record<string, unknown> }[];
    expect(items[0].entry).not.toHaveProperty('content_md');
    expect(items[0].entry.excerpt).toBe('正文');
  });
});
