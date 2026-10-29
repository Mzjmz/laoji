import type { SupabaseClient } from '@supabase/supabase-js';
import { beforeAll, describe, expect, it } from 'vitest';
import { server } from '@/mocks/node';
import { EMBED_FAIL_LIMIT } from '@/server/kb/embed';
import { SupabaseCoreRepo, SupabaseEntriesRepo } from '@/server/kb/repo/supabase';
import type { EntryRow } from '@/server/kb/repo/types';
import { gate, withUsers, type LocalDb } from './local';

/**
 * 真库：条目乐观锁、分类内软删计数、按 id 只回本人、向量失败计到 3 次。
 * 不写 jd_text，不碰 prep。没有本机 URL 时 gate() 跳过，不连接远程库。
 * 只删除本次创建的用户，级联清掉其行。没有新迁移。
 */
const opened = gate();

type NewEntry = Omit<
  EntryRow,
  'id' | 'created_at' | 'updated_at' | 'deleted_at' | 'version' | 'embedding_status'
>;

function entryInput(userId: string, spaceId: string, categoryId: string, title: string): NewEntry {
  return {
    user_id: userId,
    space_id: spaceId,
    category_id: categoryId,
    title,
    question: null,
    key_points: [],
    content_md: null,
    tags: [],
    difficulty: null,
    source_type: 'manual',
    source_ref_id: null,
    status: 'active',
  };
}

async function insertId(
  client: SupabaseClient,
  table: 'space' | 'category',
  row: Record<string, unknown>,
): Promise<string> {
  const inserted = await client.from(table).insert(row).select('id').single();
  if (inserted.error || !inserted.data?.id) {
    throw new Error(`${table} ${inserted.error?.code ?? 'missing'}`);
  }
  return inserted.data.id;
}

/** 同一空间两个分类。名称只在本次用户内唯一。 */
async function spot(client: SupabaseClient, userId: string, name: string) {
  const spaceId = await insertId(client, 'space', {
    user_id: userId,
    name,
    type: 'custom',
  });
  const keepId = await insertId(client, 'category', {
    user_id: userId,
    space_id: spaceId,
    name: '留下',
  });
  const dropId = await insertId(client, 'category', {
    user_id: userId,
    space_id: spaceId,
    name: '删掉',
  });
  return { spaceId, keepId, dropId };
}

function idsOf(rows: EntryRow[]): string[] {
  return rows.map((row) => row.id).sort();
}

describe('条目更新与向量状态真库', () => {
  if (!opened.db) {
    it.skip(opened.skip, () => {});
    return;
  }
  const db: LocalDb = opened.db;
  beforeAll(() => {
    server.close();
  });

  it('updateEntry 版本不符不改行，成功则 version+1 且 updated_at 推进', async () => {
    await withUsers(db, async ({ admin, a, b }) => {
      const here = await spot(a.client, a.id, '更新');
      const entries = new SupabaseEntriesRepo(a.client, admin);
      const other = new SupabaseEntriesRepo(b.client, admin);
      const created = await entries.insertEntry(
        entryInput(a.id, here.spaceId, here.keepId, '原标题'),
      );
      expect(created).toMatchObject({ version: 1, embedding_status: 'pending', title: '原标题' });

      expect(await entries.updateEntry(a.id, created.id, 2, { title: '错版' })).toBeNull();
      const untouched = await entries.getEntry(a.id, created.id);
      expect(untouched).toMatchObject({
        title: '原标题',
        version: 1,
        updated_at: created.updated_at,
      });

      const saved = await entries.updateEntry(a.id, created.id, 1, {
        title: '新标题',
        content_md: '改过的正文',
      });
      expect(saved).toMatchObject({
        title: '新标题',
        content_md: '改过的正文',
        version: 2,
        embedding_status: 'pending',
        created_at: created.created_at,
      });
      if (!saved) throw new Error('updateEntry returned null');
      expect(saved.updated_at > created.updated_at).toBe(true);
      expect(await entries.getEmbeddingRetry(a.id, created.id)).toBe(0);

      const again = await entries.updateEntry(a.id, created.id, 2, { title: '再改' });
      expect(again).toMatchObject({ title: '再改', version: 3, content_md: '改过的正文' });
      if (!again) throw new Error('updateEntry returned null');
      expect(again.updated_at > saved.updated_at).toBe(true);

      expect(await entries.updateEntry(a.id, created.id, 1, { title: '旧版' })).toBeNull();
      expect(await other.updateEntry(b.id, created.id, 3, { title: '别人' })).toBeNull();
      expect(await other.updateEntry(a.id, created.id, 3, { title: '别人' })).toBeNull();
      const kept = await entries.getEntry(a.id, created.id);
      expect(kept).toMatchObject({ title: '再改', version: 3, updated_at: again.updated_at });

      expect(await entries.softDeleteEntry(a.id, created.id)).toBe(true);
      expect(await entries.updateEntry(a.id, created.id, 3, { title: '删后' })).toBeNull();
      const stored = await admin
        .from('entry')
        .select('title, version, deleted_at')
        .eq('id', created.id)
        .single();
      expect(stored.error).toBeNull();
      expect(stored.data).toMatchObject({ title: '再改', version: 3 });
      expect(stored.data?.deleted_at).toEqual(expect.any(String));
    });
  }, 60_000);

  it('softDeleteEntriesInCategory 只删该用户该分类，计数与另一分类一致', async () => {
    await withUsers(db, async ({ admin, a, b }) => {
      const mine = await spot(a.client, a.id, '分类甲');
      const theirs = await spot(b.client, b.id, '分类乙');
      const entries = new SupabaseEntriesRepo(a.client, admin);
      const entriesB = new SupabaseEntriesRepo(b.client, admin);
      const core = new SupabaseCoreRepo(a.client, admin);
      const coreB = new SupabaseCoreRepo(b.client, admin);

      const dropped = [];
      for (const title of ['甲一', '甲二', '甲三']) {
        dropped.push(await entries.insertEntry(entryInput(a.id, mine.spaceId, mine.dropId, title)));
      }
      const kept = [];
      for (const title of ['留一', '留二']) {
        kept.push(await entries.insertEntry(entryInput(a.id, mine.spaceId, mine.keepId, title)));
      }
      const already = dropped[2];
      if (!already) throw new Error('missing entry');
      expect(await entries.softDeleteEntry(a.id, already.id)).toBe(true);
      const prior = await admin.from('entry').select('deleted_at').eq('id', already.id).single();
      expect(prior.error).toBeNull();
      expect(typeof prior.data?.deleted_at).toBe('string');

      const intruder = await entriesB.insertEntry(
        entryInput(b.id, theirs.spaceId, mine.dropId, '别人的'),
      );

      expect(await entries.countEntries(a.id, { categoryId: mine.dropId })).toBe(2);
      expect(await entries.countEntries(a.id, { categoryId: mine.keepId })).toBe(2);
      expect(await entries.countEntries(a.id, {})).toBe(4);
      expect(await entriesB.countEntries(b.id, {})).toBe(1);

      await core.softDeleteEntriesInCategory(a.id, mine.dropId);

      expect(await entries.countEntries(a.id, { categoryId: mine.dropId })).toBe(0);
      expect(await entries.countEntries(a.id, { categoryId: mine.keepId })).toBe(2);
      expect(await entries.countEntries(a.id, {})).toBe(2);
      expect(await entriesB.countEntries(b.id, {})).toBe(1);
      for (const row of dropped) expect(await entries.getEntry(a.id, row.id)).toBeNull();
      for (const row of kept) {
        expect(await entries.getEntry(a.id, row.id)).toMatchObject({
          category_id: mine.keepId,
          deleted_at: null,
        });
      }
      expect(await entriesB.getEntry(b.id, intruder.id)).toMatchObject({
        title: '别人的',
        category_id: mine.dropId,
        deleted_at: null,
      });

      const after = await admin
        .from('entry')
        .select('id, deleted_at')
        .in('id', [...dropped.map((row) => row.id), ...kept.map((row) => row.id), intruder.id]);
      expect(after.error).toBeNull();
      const deletedAt = new Map((after.data ?? []).map((row) => [row.id, row.deleted_at]));
      expect(deletedAt.get(already.id)).toBe(prior.data?.deleted_at);
      expect(deletedAt.get(dropped[0]?.id)).toEqual(expect.any(String));
      expect(deletedAt.get(dropped[1]?.id)).toEqual(expect.any(String));
      expect(deletedAt.get(kept[0]?.id)).toBeNull();
      expect(deletedAt.get(kept[1]?.id)).toBeNull();
      expect(deletedAt.get(intruder.id)).toBeNull();

      await core.softDeleteEntriesInCategory(a.id, mine.dropId);
      expect(await entries.countEntries(a.id, { categoryId: mine.dropId })).toBe(0);
      expect(await entries.countEntries(a.id, { categoryId: mine.keepId })).toBe(2);

      await coreB.softDeleteEntriesInCategory(b.id, mine.keepId);
      expect(await entries.countEntries(a.id, { categoryId: mine.keepId })).toBe(2);
      expect(await entriesB.getEntry(b.id, intruder.id)).toMatchObject({ deleted_at: null });

      await coreB.softDeleteEntriesInCategory(b.id, mine.dropId);
      expect(await entriesB.countEntries(b.id, {})).toBe(0);
      expect(await entriesB.getEntry(b.id, intruder.id)).toBeNull();
      expect(await entries.countEntries(a.id, {})).toBe(2);
      const still = await admin.from('entry').select('deleted_at').eq('id', already.id).single();
      expect(still.error).toBeNull();
      expect(still.data?.deleted_at).toBe(prior.data?.deleted_at);
    });
  }, 60_000);

  it('getEntriesByIds 只回本人未删除的条目', async () => {
    await withUsers(db, async ({ admin, a, b }) => {
      const mine = await spot(a.client, a.id, '读取甲');
      const theirs = await spot(b.client, b.id, '读取乙');
      const entries = new SupabaseEntriesRepo(a.client, admin);
      const entriesB = new SupabaseEntriesRepo(b.client, admin);
      const a1 = await entries.insertEntry(entryInput(a.id, mine.spaceId, mine.keepId, '甲一条'));
      const a2 = await entries.insertEntry(entryInput(a.id, mine.spaceId, mine.keepId, '甲二条'));
      const b1 = await entriesB.insertEntry(
        entryInput(b.id, theirs.spaceId, theirs.keepId, '乙一条'),
      );
      const missing = crypto.randomUUID();
      const asked = [a1.id, a2.id, b1.id, missing];

      expect(idsOf(await entries.getEntriesByIds(a.id, asked))).toEqual(idsOf([a1, a2]));
      expect(idsOf(await entriesB.getEntriesByIds(b.id, asked))).toEqual([b1.id]);
      expect(await entries.getEntriesByIds(a.id, [])).toEqual([]);
      expect(await entries.getEntriesByIds(b.id, [b1.id])).toEqual([]);
      expect(idsOf(await entries.getEntriesByIds(a.id, [a1.id, a1.id]))).toEqual([a1.id]);

      expect(await entries.softDeleteEntry(a.id, a2.id)).toBe(true);
      expect(idsOf(await entries.getEntriesByIds(a.id, [a1.id, a2.id, b1.id]))).toEqual([a1.id]);
      expect(await entriesB.getEntry(b.id, b1.id)).toMatchObject({ title: '乙一条' });
    });
  }, 60_000);

  it('AC-G-12 setEmbeddingStatus 与 getEmbeddingRetry 计到 3 次后 failed', async () => {
    expect(EMBED_FAIL_LIMIT).toBe(3);
    await withUsers(db, async ({ admin, a, b }) => {
      const mine = await spot(a.client, a.id, '向量甲');
      const entries = new SupabaseEntriesRepo(a.client, admin);
      const entriesB = new SupabaseEntriesRepo(b.client, admin);
      const entry = await entries.insertEntry(
        entryInput(a.id, mine.spaceId, mine.keepId, '待索引'),
      );
      expect(entry.version).toBe(1);
      expect(await entries.getEmbeddingRetry(a.id, entry.id)).toBe(0);

      const seen: EntryRow['embedding_status'][] = [];
      for (let n = 1; n <= EMBED_FAIL_LIMIT; n += 1) {
        const prev = await entries.getEmbeddingRetry(a.id, entry.id);
        expect(prev).toBe(n - 1);
        const status = (prev ?? 0) + 1 >= EMBED_FAIL_LIMIT ? 'failed' : 'pending';
        const saved = await entries.setEmbeddingStatus(a.id, entry.id, status, 1);
        expect(saved).toMatchObject({
          id: entry.id,
          embedding_status: status,
          version: 1,
          title: '待索引',
        });
        expect(await entries.getEmbeddingRetry(a.id, entry.id)).toBe(n);
        seen.push(status);
      }
      expect(seen).toEqual(['pending', 'pending', 'failed']);

      const column = await admin
        .from('entry')
        .select('embedding_status, embedding_retry, version')
        .eq('id', entry.id)
        .single();
      expect(column.error).toBeNull();
      expect(column.data).toMatchObject({
        embedding_status: 'failed',
        embedding_retry: 3,
        version: 1,
      });
      const vectors = await admin
        .from('entry_embedding')
        .select('entry_id')
        .eq('entry_id', entry.id);
      expect(vectors.error).toBeNull();
      expect(vectors.data).toEqual([]);

      const edited = await entries.updateEntry(a.id, entry.id, 1, { title: '改过标题' });
      expect(edited).toMatchObject({
        title: '改过标题',
        version: 2,
        embedding_status: 'failed',
      });
      expect(await entries.getEmbeddingRetry(a.id, entry.id)).toBe(3);

      expect(await entriesB.setEmbeddingStatus(b.id, entry.id, 'failed', 1)).toBeNull();
      expect(await entriesB.setEmbeddingStatus(a.id, entry.id, 'pending', 1)).toBeNull();
      expect(await entries.getEmbeddingRetry(a.id, entry.id)).toBe(3);
      expect(await entriesB.getEmbeddingRetry(b.id, entry.id)).toBeNull();
      expect(await entriesB.getEmbeddingRetry(a.id, entry.id)).toBeNull();

      const quiet = await entries.insertEntry(
        entryInput(a.id, mine.spaceId, mine.keepId, '直接完成'),
      );
      const done = await entries.setEmbeddingStatus(a.id, quiet.id, 'done');
      expect(done).toMatchObject({ embedding_status: 'done', version: 1 });
      expect(await entries.getEmbeddingRetry(a.id, quiet.id)).toBe(0);

      const gone = crypto.randomUUID();
      expect(await entries.getEmbeddingRetry(a.id, gone)).toBeNull();
      expect(await entries.setEmbeddingStatus(a.id, gone, 'failed', 1)).toBeNull();

      expect(await entries.softDeleteEntry(a.id, entry.id)).toBe(true);
      expect(await entries.getEmbeddingRetry(a.id, entry.id)).toBeNull();
      expect(await entries.setEmbeddingStatus(a.id, entry.id, 'failed', 1)).toBeNull();
      const frozen = await admin
        .from('entry')
        .select('embedding_status, embedding_retry, version')
        .eq('id', entry.id)
        .single();
      expect(frozen.error).toBeNull();
      expect(frozen.data).toMatchObject({
        embedding_status: 'failed',
        embedding_retry: 3,
        version: 2,
      });
    });
  }, 60_000);
});
