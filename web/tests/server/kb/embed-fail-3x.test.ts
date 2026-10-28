import { describe, expect, it } from 'vitest';
import { MockEmbedder, selectForDailyReembed, writeEntryEmbedding } from '@/server/kb/embed';
import { MemoryRepo } from '@/server/kb/repo/memory';
import { createEntry } from '@/server/kb/services/entries';
import { search } from '@/server/kb/services/search';
import { createCategory, createSpace } from '@/server/kb/services/spaces';
import { UID, memCtx } from './helpers';

const TITLE = '仓颉索引词';

async function setup(embedder = new MockEmbedder({ fail: true })) {
  const ctx = memCtx(new MemoryRepo(), UID, embedder);
  const sp = await createSpace(ctx, { name: '仓颉空间' });
  const cat = await createCategory(ctx, sp.id, { name: '索引分类' });
  return { ctx, embedder, sp, cat };
}

/** MockEmbedder 每次都抛。第 1 次由 createEntry 触发，其后直接再嵌。 */
async function failTimes(
  ctx: ReturnType<typeof memCtx>,
  categoryId: string,
  title: string,
  times: number,
) {
  const created = await createEntry(ctx, {
    title,
    category_id: categoryId,
    status: 'active',
    content_md: '虚构正文，仅供关键词检索',
  });
  const first = await ctx.repo.getEntry(ctx.userId, created.id);
  if (!first) throw new Error('missing entry');
  let row = first;
  for (let i = 1; i < times; i++) row = await writeEntryEmbedding(ctx, row);
  return row;
}

describe('AC-G-12 向量连续失败 3 次', () => {
  it('AC-G-12 第 1 次失败保持 pending 且 retry=1', async () => {
    const { ctx, embedder, cat } = await setup();
    const row = await failTimes(ctx, cat.id, TITLE, 1);
    expect(embedder.calls).toBe(1);
    expect(row.embedding_status).toBe('pending');
    expect(ctx.repo.embeddingRetry.get(row.id)).toBe(1);
    expect(ctx.repo.embeddings).toHaveLength(0);
  });

  it('AC-G-12 第 2 次失败保持 pending 且 retry=2', async () => {
    const { ctx, embedder, cat } = await setup();
    const row = await failTimes(ctx, cat.id, TITLE, 2);
    expect(embedder.calls).toBe(2);
    expect(row.embedding_status).toBe('pending');
    expect(ctx.repo.embeddingRetry.get(row.id)).toBe(2);
  });

  it('AC-G-12 第 3 次失败后 embedding_status=failed 且 retry=3', async () => {
    const { ctx, embedder, cat } = await setup();
    const row = await failTimes(ctx, cat.id, TITLE, 3);
    expect(embedder.calls).toBe(3);
    expect(row.embedding_status).toBe('failed');
    expect(ctx.repo.embeddingRetry.get(row.id)).toBe(3);
    expect(ctx.repo.embeddings.some((e) => e.entry_id === row.id)).toBe(false);
    const stored = await ctx.repo.getEntry(ctx.userId, row.id);
    expect(stored?.embedding_status).toBe('failed');
  });

  it('AC-G-12 失败后 mode=keyword 搜到条目，mode=semantic 不报错', async () => {
    const { ctx, embedder, cat } = await setup();
    const row = await failTimes(ctx, cat.id, TITLE, 3);
    const calls = embedder.calls;
    const kw = await search(ctx, { query: TITLE, mode: 'keyword' });
    expect(embedder.calls).toBe(calls);
    expect(kw).toMatchObject({ degraded: false, mode_used: 'keyword', total: 1 });
    expect(kw.items.map((i) => i.entry.id)).toEqual([row.id]);

    embedder.fail = false;
    const sem = await search(ctx, { query: TITLE, mode: 'semantic' });
    expect(sem).toMatchObject({ degraded: false, mode_used: 'semantic' });
    expect(sem.items).toEqual([]);
  });

  it('AC-G-12 每日补跑 svc-reembed 选中 failed 条目', async () => {
    const embedder = new MockEmbedder();
    const { ctx, cat } = await setup(embedder);
    const done = await createEntry(ctx, {
      title: '仓颉完成词',
      category_id: cat.id,
      status: 'active',
    });
    expect(done.embedding_status).toBe('done');
    embedder.fail = true;
    const pending = await failTimes(ctx, cat.id, '仓颉待补词', 1);
    const failed = await failTimes(ctx, cat.id, '仓颉失败词', 3);
    const gone = await failTimes(ctx, cat.id, '仓颉删除词', 1);
    expect(await ctx.repo.softDeleteEntry(ctx.userId, gone.id)).toBe(true);

    expect(selectForDailyReembed(ctx.repo.entries).map((e) => e.id)).toEqual([
      pending.id,
      failed.id,
    ]);
    const before = embedder.calls;
    const again = await writeEntryEmbedding(ctx, failed);
    expect(embedder.calls).toBe(before + 1);
    expect(again.embedding_status).toBe('failed');
    expect(ctx.repo.embeddingRetry.get(failed.id)).toBe(4);
    expect(selectForDailyReembed(ctx.repo.entries).some((e) => e.id === failed.id)).toBe(true);
    expect(selectForDailyReembed(ctx.repo.entries).some((e) => e.id === done.id)).toBe(false);
  });
});
