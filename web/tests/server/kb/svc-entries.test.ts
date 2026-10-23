import { describe, expect, it } from 'vitest';
import {
  createEntry,
  deleteEntry,
  getEntry,
  listEntries,
  makeExcerpt,
  updateEntry,
} from '@/server/kb/services/entries';
import { createCategory, createSpace } from '@/server/kb/services/spaces';
import { OTHER, err, memCtx } from './helpers';

async function setup() {
  const ctx = memCtx();
  const sp = await createSpace(ctx, { name: 'S' });
  const cat = await createCategory(ctx, sp.id, { name: 'C' });
  const sp2 = await createSpace(ctx, { name: 'S2' });
  const cat2 = await createCategory(ctx, sp2.id, { name: 'C2' });
  return { ctx, sp, cat, sp2, cat2 };
}

describe('makeExcerpt', () => {
  it('去 Markdown，最多 120 字', () => {
    expect(makeExcerpt('# 标题\n**粗体** [链接](http://x) `code`')).toBe('标题 粗体 链接 code');
    expect([...makeExcerpt('字'.repeat(200))]).toHaveLength(120);
    expect(makeExcerpt(null)).toBe('');
  });
});

describe('entries', () => {
  it('创建：空间取自分类，默认 draft/manual，version=1', async () => {
    const { ctx, sp, cat } = await setup();
    const e = await createEntry(ctx, { title: ' T ', category_id: cat.id, content_md: '# hi' });
    expect(e).toMatchObject({
      title: 'T',
      space_id: sp.id,
      status: 'draft',
      source_type: 'manual',
      version: 1,
      excerpt: 'hi',
    });
  });
  it('创建：缺 title/category 400；分类不在给定空间 400', async () => {
    const { ctx, sp, cat2 } = await setup();
    expect((await err(createEntry(ctx, { category_id: cat2.id }))).status).toBe(400);
    expect((await err(createEntry(ctx, { title: 't' }))).status).toBe(400);
    expect(
      (await err(createEntry(ctx, { title: 't', space_id: sp.id, category_id: cat2.id }))).details,
    ).toEqual({ field: 'category_id', reason: 'not_in_space' });
  });
  it('entries_max：null 不限制；设为 3 时第 4 条 409 LIMIT_EXCEEDED', async () => {
    const { ctx, cat } = await setup();
    for (let i = 0; i < 3; i++) await createEntry(ctx, { title: `t${i}`, category_id: cat.id });
    ctx.repo.entriesMax = 3;
    expect(await err(createEntry(ctx, { title: 'x', category_id: cat.id }))).toMatchObject({
      code: 'LIMIT_EXCEEDED',
      status: 409,
      details: { resource: 'entry', limit: 3 },
    });
  });
  it('entries_max 读取失败按不限制', async () => {
    const { ctx, cat } = await setup();
    ctx.repo.getEntriesMax = async () => {
      throw new Error('db');
    };
    await expect(createEntry(ctx, { title: 't', category_id: cat.id })).resolves.toBeTruthy();
  });
  it('乐观锁：版本冲突 409 STATE_CONFLICT {reason, current_version}', async () => {
    const { ctx, cat } = await setup();
    const e = await createEntry(ctx, { title: 't', category_id: cat.id });
    expect((await updateEntry(ctx, e.id, { version: 1, title: 'u' })).version).toBe(2);
    expect(await err(updateEntry(ctx, e.id, { version: 1, title: 'v' }))).toEqual({
      code: 'STATE_CONFLICT',
      status: 409,
      details: { reason: 'version_conflict', current_version: 2 },
    });
  });
  it('更新：改分类时空间跟随；内容变化重置 embedding_status', async () => {
    const { ctx, cat, sp2, cat2 } = await setup();
    const e = await createEntry(ctx, { title: 't', category_id: cat.id });
    const u = await updateEntry(ctx, e.id, { version: 1, category_id: cat2.id, content_md: 'x' });
    expect(u).toMatchObject({
      space_id: sp2.id,
      category_id: cat2.id,
      embedding_status: 'pending',
    });
  });
  it('他人条目 / 已删除 → 404', async () => {
    const { ctx, cat } = await setup();
    const e = await createEntry(ctx, { title: 't', category_id: cat.id });
    expect((await err(getEntry(memCtx(ctx.repo, OTHER), e.id))).status).toBe(404);
    await deleteEntry(ctx, e.id);
    expect((await err(getEntry(ctx, e.id))).status).toBe(404);
    expect((await err(deleteEntry(ctx, e.id))).status).toBe(404);
  });
  it('列表：不返回 content_md，带 excerpt；cursor 分页', async () => {
    const { ctx, cat } = await setup();
    for (const t of ['c', 'a', 'b'])
      await createEntry(ctx, { title: t, category_id: cat.id, content_md: t });
    const p1 = await listEntries(ctx, new URLSearchParams({ sort: 'title_asc', limit: '2' }));
    expect(p1.items.map((e) => e.title)).toEqual(['a', 'b']);
    expect(p1.items[0]).not.toHaveProperty('content_md');
    expect(p1.items[0].excerpt).toBe('a');
    const p2 = await listEntries(
      ctx,
      new URLSearchParams({ sort: 'title_asc', limit: '2', cursor: p1.next_cursor! }),
    );
    expect(p2.items.map((e) => e.title)).toEqual(['c']);
    expect(p2.next_cursor).toBeNull();
  });
  it('列表：cursor 与 sort 不匹配 / 乱码 → 400；limit 越界 400', async () => {
    const { ctx, cat } = await setup();
    for (const t of ['a', 'b']) await createEntry(ctx, { title: t, category_id: cat.id });
    const p1 = await listEntries(ctx, new URLSearchParams({ sort: 'title_asc', limit: '1' }));
    const bad = (q: Record<string, string>) => err(listEntries(ctx, new URLSearchParams(q)));
    expect((await bad({ sort: 'created_desc', cursor: p1.next_cursor! })).details).toEqual({
      field: 'cursor',
      reason: 'invalid',
    });
    expect((await bad({ cursor: '%%%' })).status).toBe(400);
    expect((await bad({ limit: '51' })).status).toBe(400);
  });
});
