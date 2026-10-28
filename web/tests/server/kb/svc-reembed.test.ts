import { describe, expect, it } from 'vitest';
import { MockEmbedder } from '@/server/kb/embed';
import { MemoryRepo } from '@/server/kb/repo/memory';
import { createEntry, updateEntry } from '@/server/kb/services/entries';
import { createCategory, createSpace } from '@/server/kb/services/spaces';
import { UID, memCtx } from './helpers';

async function setup(embedder = new MockEmbedder()) {
  const ctx = memCtx(new MemoryRepo(), UID, embedder);
  const sp = await createSpace(ctx, { name: 'S' });
  const cat = await createCategory(ctx, sp.id, { name: 'C' });
  return { ctx, embedder, sp, cat };
}

describe('重新向量化', () => {
  it('成功写入向量并置 done；上游失败一次则 pending、retry+1，创建仍成功', async () => {
    const ok = await setup();
    const e = await createEntry(ok.ctx, {
      title: '标题',
      category_id: ok.cat.id,
      content_md: '正文',
    });
    expect(e.embedding_status).toBe('done');
    expect(ok.embedder.calls).toBe(1);
    expect(ok.embedder.lastTexts[0]).toContain('标题');
    expect(ok.embedder.lastTexts[0]).toContain('正文');
    expect(ok.ctx.repo.embeddings[0]).toMatchObject({
      entry_id: e.id,
      chunk_index: 0,
      model: 'xai:v1@1024',
      user_id: UID,
      space_id: ok.sp.id,
    });
    expect(ok.ctx.repo.embeddings[0].embedding).toHaveLength(1024);
    const bad = await setup(new MockEmbedder({ fail: true }));
    const f = await createEntry(bad.ctx, { title: '标题', category_id: bad.cat.id });
    expect(f.embedding_status).toBe('pending');
    expect(bad.ctx.repo.embeddings).toHaveLength(0);
    expect(bad.ctx.repo.embeddingRetry.get(f.id)).toBe(1);
  });

  it('只改标题或正文才重嵌；失败不让更新失败', async () => {
    const { ctx, cat, embedder } = await setup();
    const e = await createEntry(ctx, { title: '旧', category_id: cat.id, content_md: 'a' });
    await updateEntry(ctx, e.id, { version: 1, tags: ['x'] });
    expect(embedder.calls).toBe(1);
    embedder.fail = true;
    const failed = await updateEntry(ctx, e.id, { version: 2, title: '新' });
    expect(failed.embedding_status).toBe('pending');
    expect(failed.version).toBe(3);
    expect(ctx.repo.embeddingRetry.get(e.id)).toBe(1);
    embedder.fail = false;
    const done = await updateEntry(ctx, e.id, { version: 3, content_md: 'b' });
    expect(done.embedding_status).toBe('done');
    expect(embedder.calls).toBe(3);
  });
});
