import { beforeAll, describe, expect, it } from 'vitest';
import { server } from '@/mocks/node';
import { MemoryRepo } from '@/server/kb/repo/memory';
import { SupabaseEntriesRepo } from '@/server/kb/repo/supabase/entries';
import type { EntryQuery, EntryRow } from '@/server/kb/repo/types';
import { gate, serviceClient, signIn, type LocalDb } from './local';

/**
 * title_asc 与 MemoryRepo.listEntries 的 localeCompare 对照。两边不必同序。
 *
 * | 维度 | 样本 | 内存 | 库 |
 * | --- | --- | --- | --- |
 * | 大小写 | Apple / apple / APPLE、Banana / banana、Zebra / zebra | title.localeCompare，再 id.localeCompare | 列 collation，再 id |
 * | 数字 | 0 / 1 / 2 / 02 / 10 | 字符序，不是数值序 | 同列 collation |
 * | 全角 | Ａ / ａ / Ａｐｐｌｅ / １２ | 按码点，通常不等于半角 | 可能宽度不敏感 |
 * | 中文 | 知识库 / 条目 / 中文 / 阿 / 八 | 运行时 locale | DB collation（码点或拼音） |
 * | 同名 | same×2、同名×2 | 标题相等后比 id 字符串 | 标题相等后比 uuid |
 *
 * 不断言两边顺序一致。丢行或重复时把对应用例改成 it.fails，注释标 DEFECT，不改 src。
 */
const TITLES = [
  'Apple',
  'apple',
  'APPLE',
  'Banana',
  'banana',
  'Zebra',
  'zebra',
  '0',
  '1',
  '2',
  '02',
  '10',
  '知识库',
  '条目',
  '中文',
  '阿',
  '八',
  'Ａ',
  'ａ',
  'Ａｐｐｌｅ',
  '１２',
  'same',
  'same',
  '同名',
  '同名',
] as const;

const LIMIT = 4;
const opened = gate();

type Cursor = { key: string; id: string };

async function pageTitleAsc(
  list: (after?: Cursor) => Promise<EntryRow[]>,
): Promise<{ rows: EntryRow[]; pages: number }> {
  const rows: EntryRow[] = [];
  let after: Cursor | undefined;
  let pages = 0;
  for (let n = 0; n < 40; n += 1) {
    const page = await list(after);
    pages += 1;
    rows.push(...page);
    const last = page[page.length - 1];
    if (!last || page.length < LIMIT) return { rows, pages };
    after = { key: last.title, id: last.id };
  }
  return { rows, pages };
}

function query(spaceId: string, limit: number, after?: Cursor): EntryQuery {
  return {
    sort: 'title_asc',
    limit,
    space_id: spaceId,
    ...(after ? { after } : {}),
  };
}

function idsOf(rows: EntryRow[]): string[] {
  return rows.map((row) => row.id);
}

describe('title_asc 游标分页与排序规则', () => {
  if (!opened.db) {
    it.skip(opened.skip, () => {});
    return;
  }
  const db: LocalDb = opened.db;
  beforeAll(() => {
    server.close();
  });

  it('limit=4 翻页不丢不重，拼接等于一次 limit=100', async () => {
    const admin = serviceClient(db);
    const a = await signIn(db, admin, 'collation');
    try {
      const space = await a.client
        .from('space')
        .insert({ user_id: a.id, name: '排序', type: 'custom' })
        .select('id')
        .single();
      if (space.error || !space.data) throw new Error(`space ${space.error?.code ?? 'missing'}`);
      const category = await a.client
        .from('category')
        .insert({ user_id: a.id, space_id: space.data.id, name: '默认' })
        .select('id')
        .single();
      if (category.error || !category.data) {
        throw new Error(`category ${category.error?.code ?? 'missing'}`);
      }
      const repo = new SupabaseEntriesRepo(a.client, admin);
      const inserted: EntryRow[] = [];
      for (const title of TITLES) {
        inserted.push(
          await repo.insertEntry({
            user_id: a.id,
            space_id: space.data.id,
            category_id: category.data.id,
            title,
            question: null,
            key_points: [],
            content_md: null,
            tags: [],
            difficulty: null,
            source_type: 'manual',
            source_ref_id: null,
            status: 'draft',
          }),
        );
      }
      const spaceId = space.data.id;
      const paged = await pageTitleAsc((after) =>
        repo.listEntries(a.id, query(spaceId, LIMIT, after)),
      );
      const full = await repo.listEntries(a.id, query(spaceId, 100));
      const pagedIds = idsOf(paged.rows);
      const insertedIds = idsOf(inserted);
      expect(paged.pages).toBe(Math.ceil(TITLES.length / LIMIT));
      expect(new Set(pagedIds).size, '分页有重复').toBe(pagedIds.length);
      expect([...pagedIds].sort(), '分页丢了 id').toEqual([...insertedIds].sort());
      expect(pagedIds, '分页拼接与一次查询不一致').toEqual(idsOf(full));

      const memory = new MemoryRepo();
      memory.entries = inserted.map((row) => ({ ...row }));
      const memoryPaged = await pageTitleAsc((after) =>
        memory.listEntries(a.id, query(spaceId, LIMIT, after)),
      );
      const memoryIds = idsOf(memoryPaged.rows);
      const byLocale = [...inserted].sort(
        (left, right) => left.title.localeCompare(right.title) || left.id.localeCompare(right.id),
      );
      expect(memoryIds).toEqual(idsOf(byLocale));
      const titleOf = new Map(inserted.map((row) => [row.id, row.title]));
      const collationDiff = pagedIds
        .map((id, index) => {
          const memoryId = memoryIds[index] ?? '';
          if (id === memoryId) return null;
          return { index, db: titleOf.get(id) ?? '', memory: titleOf.get(memoryId) ?? '' };
        })
        .filter((row) => row !== null);
      // 上表已记录差异维度。顺序不必相同，所以不要求 collationDiff 为空。
      expect(collationDiff.every((row) => row.db.length > 0 && row.memory.length > 0)).toBe(true);
    } finally {
      await admin.auth.admin.deleteUser(a.id);
    }
  }, 60_000);
});
