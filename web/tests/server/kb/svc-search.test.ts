import { describe, expect, it } from 'vitest';
import { MockEmbedder } from '@/server/kb/embed';
import { MemoryRepo } from '@/server/kb/repo/memory';
import { createEntry } from '@/server/kb/services/entries';
import { search } from '@/server/kb/services/search';
import { createCategory, createSpace } from '@/server/kb/services/spaces';
import { OTHER, UID, memCtx } from './helpers';

async function setup() {
  const embedder = new MockEmbedder();
  const ctx = memCtx(new MemoryRepo(), UID, embedder);
  const sp = await createSpace(ctx, { name: '数仓空间' });
  const cat = await createCategory(ctx, sp.id, { name: '模型分类' });
  const add = (title: string, extra: Record<string, unknown> = {}) =>
    createEntry(ctx, { title, category_id: cat.id, status: 'active', ...extra });
  return { ctx, embedder, sp, cat, add };
}

describe('search', () => {
  it('三种 mode、match_type、降级、高亮转义、分页 total', async () => {
    const { ctx, embedder, add } = await setup();
    const both = await add('语义句子');
    const kwOnly = await add('语义句子补充', { content_md: '另外一段完全不同的正文' });
    const hybrid = await search(ctx, { query: '语义句子' });
    expect(hybrid).toMatchObject({ mode_used: 'hybrid', degraded: false, total: 2 });
    expect(Object.fromEntries(hybrid.items.map((i) => [i.entry.id, i.match_type]))).toEqual({
      [both.id]: 'both',
      [kwOnly.id]: 'keyword',
    });
    expect(hybrid.items[0].score).toBeGreaterThan(hybrid.items[1].score);
    const sem = await search(ctx, { query: '语义句子', mode: 'semantic' });
    expect(sem.mode_used).toBe('semantic');
    expect(sem.items.map((i) => i.entry.id)).toEqual([both.id]);
    expect(sem.items[0]).toMatchObject({ match_type: 'semantic', highlights: [] });
    const kwMode = await search(ctx, { query: '语义句子', mode: 'keyword' });
    expect(kwMode.total).toBe(2);
    expect(kwMode.items.every((i) => i.match_type === 'keyword')).toBe(true);
    await add('t', { content_md: '前 <script>alert(1)</script> 后 & ok' });
    const marked = await search(ctx, { query: '<script>', mode: 'keyword' });
    const h = marked.items[0].highlights[0];
    expect(h).toContain('<mark>&lt;script&gt;</mark>');
    expect(h.includes('<script>') || h.includes('</script>')).toBe(false);
    const amp = await search(ctx, { query: '&', mode: 'keyword' });
    expect(amp.items[0].highlights[0]).toContain('<mark>&amp;</mark>');
    const ids = [(await add('词甲')).id, (await add('词乙')).id, (await add('词丙')).id];
    const before = embedder.calls;
    const page = { query: '词', mode: 'keyword' as const, sort: 'updated' as const, limit: 2 };
    const p1 = await search(ctx, { ...page, offset: 0 });
    expect(embedder.calls).toBe(before);
    expect(p1).toMatchObject({ degraded: false, mode_used: 'keyword', total: 3, has_more: true });
    expect(p1.items.map((i) => i.entry.id)).toEqual([ids[2], ids[1]]);
    const p2 = await search(ctx, { ...page, offset: 2 });
    expect(p2.items.map((i) => i.entry.id)).toEqual([ids[0]]);
    expect(p2).toMatchObject({ has_more: false, total: 3 });
    embedder.fail = true;
    expect(await search(ctx, { query: '词' })).toMatchObject({
      degraded: true,
      mode_used: 'keyword',
      total: 3,
    });
    expect(await search(ctx, { query: '词', mode: 'semantic' })).toMatchObject({
      degraded: true,
      mode_used: 'keyword',
    });
  });

  it('过滤、名称一次补全、无 N+1；删分类后 category_name 为 null', async () => {
    const { ctx, embedder, sp, cat, add } = await setup();
    const sp2 = await createSpace(ctx, { name: '另一个' });
    const cat2 = await createCategory(ctx, sp2.id, { name: '其它类' });
    const a = await add('过滤词甲', { tags: ['spark'], difficulty: 'junior' });
    const b = await createEntry(ctx, {
      title: '过滤词乙',
      category_id: cat2.id,
      status: 'active',
      tags: ['hive'],
      difficulty: 'senior',
    });
    await createEntry(ctx, { title: '过滤词草稿', category_id: cat.id });
    await ctx.repo.softDeleteEntry(ctx.userId, (await add('过滤词删')).id);
    const base = { query: '过滤词', mode: 'keyword' as const };
    expect((await search(ctx, base)).total).toBe(2);
    expect((await search(ctx, { ...base, space_ids: [sp.id] })).items[0].entry.id).toBe(a.id);
    const inCat = await search(ctx, { ...base, category_ids: [cat2.id] });
    expect(inCat.items[0].entry.id).toBe(b.id);
    expect((await search(ctx, { ...base, tags: ['spark'] })).items[0].entry.id).toBe(a.id);
    expect((await search(ctx, { ...base, difficulty: 'senior' })).items[0].entry.id).toBe(b.id);
    expect((await search(memCtx(ctx.repo, OTHER, embedder), base)).total).toBe(0);
    const hit = { spaces: 0, cats: 0, batch: 0, one: 0 };
    const repo = ctx.repo;
    const bump =
      <A extends unknown[], R>(k: keyof typeof hit, fn: (...a: A) => Promise<R>) =>
      async (...a: A): Promise<R> => {
        hit[k] += 1;
        return fn(...a);
      };
    repo.listSpaces = bump('spaces', repo.listSpaces.bind(repo));
    repo.getCategoriesByIds = bump('cats', repo.getCategoriesByIds.bind(repo));
    repo.getEntriesByIds = bump('batch', repo.getEntriesByIds.bind(repo));
    repo.getEntry = bump('one', repo.getEntry.bind(repo));
    const named = await search(ctx, base);
    expect(hit).toEqual({ spaces: 1, cats: 1, batch: 1, one: 0 });
    const pair = (id: string) => named.items.find((i) => i.entry.id === id);
    expect([pair(a.id)?.space_name, pair(a.id)?.category_name]).toEqual(['数仓空间', '模型分类']);
    expect([pair(b.id)?.space_name, pair(b.id)?.category_name]).toEqual(['另一个', '其它类']);
    await ctx.repo.softDeleteCategory(ctx.userId, cat.id);
    const after = await search(ctx, { ...base, space_ids: [sp.id] });
    expect(after.items[0].category_name).toBeNull();
    expect(after.items[0].space_name).toBe('数仓空间');
  });
});
