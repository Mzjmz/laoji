import type { SupabaseClient } from '@supabase/supabase-js';
import { beforeAll, describe, expect, it } from 'vitest';
import { server } from '@/mocks/node';
import { HttpError } from '@/server/http/respond';
import { SupabaseEntriesRepo } from '@/server/kb/repo/supabase/entries';
import type { EntryRow, SearchQuery } from '@/server/kb/repo/types';
import { gate, withUsers, type LocalDb } from './local';

/**
 * 真库：SupabaseEntriesRepo 的写入上限、关键词检索和向量维度。
 * 不覆盖 title_asc，那条在 kb-entries-collation。
 * 上限由 entry_insert_capped 读 entries_max_value()。只给本次用户写 test_config_override。
 * app_env 不是 dev 或 staging 时，调用期间改成 dev，结束改回，不改 entries_max。
 * 没有本机 URL 时 gate() 跳过。只删除本次创建的用户，级联清掉其行。
 */
const opened = gate();
const CAP = 1;
const MODEL = 'xai:v1@1024';
const DIM = 1024;

type NewEntry = Omit<
  EntryRow,
  'id' | 'created_at' | 'updated_at' | 'deleted_at' | 'version' | 'embedding_status'
>;

function entryInput(
  userId: string,
  spaceId: string,
  categoryId: string,
  title: string,
  status: EntryRow['status'],
): NewEntry {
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
    status,
  };
}

function vector(size: number): number[] {
  const values = Array.from({ length: size }, () => 0);
  values[0] = 1;
  return values;
}

function dimensions(value: unknown): number {
  if (Array.isArray(value)) return value.length;
  if (typeof value !== 'string' || !value.includes(',')) return 0;
  return value.split(',').length;
}

async function place(client: SupabaseClient, userId: string, name: string) {
  const space = await client
    .from('space')
    .insert({ user_id: userId, name, type: 'custom' })
    .select('id')
    .single();
  if (space.error || !space.data) throw new Error(`space ${space.error?.code ?? 'missing'}`);
  const category = await client
    .from('category')
    .insert({ user_id: userId, space_id: space.data.id, name: '默认' })
    .select('id')
    .single();
  if (category.error || !category.data) {
    throw new Error(`category ${category.error?.code ?? 'missing'}`);
  }
  return { spaceId: space.data.id as string, categoryId: category.data.id as string };
}

/** 用户级 entries_max。生产库不读覆盖，所以调用期间把 app_env 拨到 dev，结束写回原值。 */
async function withEntryCap(
  admin: SupabaseClient,
  userId: string,
  cap: number,
  fn: () => Promise<void>,
): Promise<void> {
  const current = await admin
    .from('system_config')
    .select('value')
    .eq('key', 'app_env')
    .maybeSingle();
  if (current.error) throw new Error(`app_env ${current.error.code ?? 'read'}`);
  if (!current.data) throw new Error('app_env missing');
  const previous = current.data.value;
  const writable = previous === 'dev' || previous === 'staging';
  const inserted = await admin.from('test_config_override').insert({
    key: 'entries_max',
    value: cap,
    scope_user_id: userId,
    expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
  });
  if (inserted.error) throw new Error(`entries_max override ${inserted.error.code ?? 'insert'}`);
  let flipped = false;
  let failure: unknown;
  try {
    if (!writable) {
      const updated = await admin
        .from('system_config')
        .update({ value: 'dev' })
        .eq('key', 'app_env')
        .select('value');
      if (updated.error || updated.data?.length !== 1 || updated.data[0]?.value !== 'dev') {
        throw new Error(`app_env ${updated.error?.code ?? 'update'}`);
      }
      flipped = true;
    }
    await fn();
  } catch (error) {
    failure = error;
  } finally {
    if (flipped) {
      const restored = await admin
        .from('system_config')
        .update({ value: previous })
        .eq('key', 'app_env')
        .select('value');
      const back = restored.data?.[0]?.value;
      if (restored.error || JSON.stringify(back) !== JSON.stringify(previous)) {
        const why = restored.error?.code ?? 'mismatch';
        const prior = failure instanceof Error ? failure.message : '';
        failure = new Error(prior ? `${prior}; app_env restore ${why}` : `app_env restore ${why}`);
      }
    }
    const removed = await admin
      .from('test_config_override')
      .delete()
      .eq('key', 'entries_max')
      .eq('scope_user_id', userId);
    if (removed.error) failure = failure ?? new Error(`override cleanup ${removed.error.code}`);
  }
  if (failure) throw failure;
}

function keywordQuery(token: string, offset: number, limit: number): SearchQuery {
  return {
    query: token,
    mode: 'keyword',
    sort: 'relevance',
    offset,
    limit,
    query_vec: null,
    model: MODEL,
  };
}

describe('条目写入上限与搜索真库', () => {
  if (!opened.db) {
    it.skip(opened.skip, () => {});
    return;
  }
  const db: LocalDb = opened.db;
  beforeAll(() => {
    server.close();
  });

  it('entry_insert_capped 到上限拒绝，并发两笔只成一笔', async () => {
    await withUsers(db, async ({ admin, a }) => {
      const spot = await place(a.client, a.id, '上限');
      const repo = new SupabaseEntriesRepo(a.client, admin);
      const input = (title: string) =>
        entryInput(a.id, spot.spaceId, spot.categoryId, title, 'draft');
      await withEntryCap(admin, a.id, CAP, async () => {
        const first = await repo.insertEntryCapped(input('先到'), CAP);
        expect(first).not.toBe('limit_exceeded');
        if (typeof first === 'string') throw new Error('limit_exceeded');
        await expect(repo.insertEntryCapped(input('超限'), CAP)).rejects.toMatchObject({
          code: 'LIMIT_EXCEEDED',
          message: `最多 ${CAP} 条条目`,
          details: { resource: 'entry', limit: CAP },
        });
        expect(await repo.countEntries(a.id, {})).toBe(1);
        expect(await repo.softDeleteEntry(a.id, first.id)).toBe(true);
        expect(await repo.countEntries(a.id, {})).toBe(0);

        const raced = await Promise.allSettled([
          repo.insertEntryCapped(input('并发甲'), CAP),
          repo.insertEntryCapped(input('并发乙'), CAP),
        ]);
        let wins = 0;
        let limits = 0;
        for (const item of raced) {
          if (item.status === 'fulfilled') {
            expect(item.value).not.toBe('limit_exceeded');
            wins += 1;
          } else {
            expect(item.reason).toBeInstanceOf(HttpError);
            expect(item.reason).toMatchObject({
              code: 'LIMIT_EXCEEDED',
              details: { resource: 'entry', limit: CAP },
            });
            limits += 1;
          }
        }
        expect(wins).toBe(1);
        expect(limits).toBe(1);
        expect(await repo.countEntries(a.id, {})).toBe(1);
        await expect(repo.insertEntryCapped(input('再超'), CAP)).rejects.toMatchObject({
          code: 'LIMIT_EXCEEDED',
          details: { resource: 'entry', limit: CAP },
        });
        expect(await repo.countEntries(a.id, {})).toBe(1);
      });
    });
  }, 60_000);

  it('search_entries_with_total 关键词命中，total 与分页一致，软删不出现，跨用户不可见', async () => {
    await withUsers(db, async ({ admin, a, b }) => {
      const spotA = await place(a.client, a.id, '检索甲');
      const spotB = await place(b.client, b.id, '检索乙');
      const token = `kw${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
      const repoA = new SupabaseEntriesRepo(a.client, admin);
      const repoB = new SupabaseEntriesRepo(b.client, admin);
      const live: EntryRow[] = [];
      for (let n = 1; n <= 5; n += 1) {
        live.push(
          await repoA.insertEntry(
            entryInput(a.id, spotA.spaceId, spotA.categoryId, `${token}${n}`, 'active'),
          ),
        );
      }
      const draft = await repoA.insertEntry(
        entryInput(a.id, spotA.spaceId, spotA.categoryId, `${token}draft`, 'draft'),
      );
      const gone = await repoA.insertEntry(
        entryInput(a.id, spotA.spaceId, spotA.categoryId, `${token}gone`, 'active'),
      );
      expect(await repoA.softDeleteEntry(a.id, gone.id)).toBe(true);
      const miss = await repoA.insertEntry(
        entryInput(a.id, spotA.spaceId, spotA.categoryId, '其他笔记', 'active'),
      );
      const other = await repoB.insertEntry(
        entryInput(b.id, spotB.spaceId, spotB.categoryId, `${token}bb`, 'active'),
      );

      const pages = [];
      for (const offset of [0, 2, 4]) {
        pages.push(await repoA.searchEntries(a.id, keywordQuery(token, offset, 2)));
      }
      expect(pages.map((page) => page.hits.length)).toEqual([2, 2, 1]);
      expect(pages.map((page) => page.total)).toEqual([5, 5, 5]);
      const paged = pages.flatMap((page) => page.hits.map((hit) => hit.entry_id));
      expect(new Set(paged).size).toBe(paged.length);
      const full = await repoA.searchEntries(a.id, keywordQuery(token, 0, 100));
      expect(full.total).toBe(5);
      expect(full.hits.map((hit) => hit.entry_id)).toEqual(paged);
      expect([...paged].sort()).toEqual(live.map((row) => row.id).sort());
      for (const hit of full.hits) expect(hit.kw_score).toBeGreaterThan(0);
      for (const hidden of [draft.id, gone.id, miss.id, other.id]) {
        expect(paged).not.toContain(hidden);
      }
      const beyond = await repoA.searchEntries(a.id, keywordQuery(token, 10, 2));
      expect(beyond.hits).toEqual([]);
      expect(beyond.total).toBe(0);

      const seenByB = await repoB.searchEntries(b.id, keywordQuery(token, 0, 20));
      expect(seenByB.total).toBe(1);
      expect(seenByB.hits.map((hit) => hit.entry_id)).toEqual([other.id]);
      expect(seenByB.hits[0]?.kw_score).toBeGreaterThan(0);
      const emptyForA = await repoA.searchEntries(a.id, keywordQuery('完全无关的检索词', 0, 20));
      expect(emptyForA).toEqual({ hits: [], total: 0 });
    });
  }, 60_000);

  it('entry_embedding 维度 1024 写入成功，错误维度被拒', async () => {
    await withUsers(db, async ({ admin, a }) => {
      const spot = await place(a.client, a.id, '向量');
      const repo = new SupabaseEntriesRepo(a.client, admin);
      const entry = await repo.insertEntry(
        entryInput(a.id, spot.spaceId, spot.categoryId, '向量条目', 'active'),
      );
      const base = {
        entry_id: entry.id,
        user_id: a.id,
        space_id: spot.spaceId,
        chunk_text: '片段',
        model: MODEL,
      };
      await repo.upsertEmbedding({ ...base, chunk_index: 0, embedding: vector(DIM) });
      const saved = await admin
        .from('entry_embedding')
        .select('model, embedding')
        .eq('entry_id', entry.id)
        .eq('chunk_index', 0)
        .single();
      expect(saved.error).toBeNull();
      expect(saved.data?.model).toBe(MODEL);
      expect(dimensions(saved.data?.embedding)).toBe(DIM);

      await expect(
        repo.upsertEmbedding({ ...base, chunk_index: 1, embedding: vector(512) }),
      ).rejects.toThrow(/^db error /);
      const left = await admin
        .from('entry_embedding')
        .select('chunk_index')
        .eq('entry_id', entry.id);
      expect(left.error).toBeNull();
      expect(left.data?.map((row) => row.chunk_index)).toEqual([0]);
    });
  }, 60_000);
});
