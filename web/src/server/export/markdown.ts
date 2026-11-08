import 'server-only';
import type { Ctx } from '@/server/kb/context';
import type { CategoryRow, SpaceRow } from '@/server/kb/repo/types';
import { listEntries, toEntry } from '@/server/kb/services/entries';
import { ownSpace } from '@/server/kb/services/spaces';
import type { ExportScope } from './ports';

const PAGE = 50;
/** 同一空间的 id 每批最多 100 个，走 getEntriesByIds，不再逐条 getEntry。 */
const ENTRY_BATCH = 100;
/** listEntries 单页最多 50，翻页上限防止游标异常时死循环。 */
const MAX_PAGES = 400;
const ILLEGAL = /[\\/:*?"<>|\u0000-\u001f\u007f]/g;

type MdEntry = {
  id: string;
  category_id: string;
  title: string;
  status: string;
  difficulty: string | null;
  tags: string[];
  source_type: string;
  created_at: string;
  updated_at: string;
  question?: string;
  key_points: string[];
  content_md?: string;
};

type Loaded = {
  entry: MdEntry;
  space: SpaceRow;
  category: CategoryRow | null;
};

function segment(name: string): string {
  const cleaned = name.replace(ILLEGAL, '_').replace(/^[\s.]+|[\s.]+$/g, '');
  const base = cleaned.length > 0 ? cleaned : 'untitled';
  return base.slice(0, 80);
}

function byCreated(
  a: { created_at: string; id: string },
  b: { created_at: string; id: string },
): number {
  return a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id);
}

/** 同一目录内大小写不敏感。先到的保留原名，之后是 name(2)、name(3)。 */
function allocate(used: Set<string>, base: string): string {
  const taken = (name: string) => used.has(name.toLowerCase());
  let name = base;
  if (taken(name)) {
    let n = 2;
    while (taken(`${base}(${n})`)) n += 1;
    name = `${base}(${n})`;
  }
  used.add(name.toLowerCase());
  return name;
}

async function entryIds(ctx: Ctx, spaceId: string): Promise<string[]> {
  const ids: string[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const params = new URLSearchParams({
      limit: String(PAGE),
      sort: 'created_desc',
      space_id: spaceId,
    });
    if (cursor) params.set('cursor', cursor);
    const res = await listEntries(ctx, params);
    for (const item of res.items) ids.push(item.id);
    if (!res.next_cursor || res.next_cursor === cursor) return ids;
    cursor = res.next_cursor;
  }
  return ids;
}

/** 缺席的 id 与旧的 NOT_FOUND 一样跳过。仓库抛错则整批抛出。 */
async function entriesInOrder(ctx: Ctx, ids: string[]): Promise<MdEntry[]> {
  const entries: MdEntry[] = [];
  for (let offset = 0; offset < ids.length; offset += ENTRY_BATCH) {
    const batch = ids.slice(offset, offset + ENTRY_BATCH);
    const rows = await ctx.repo.getEntriesByIds(ctx.userId, batch);
    const byId = new Map(rows.map((row) => [row.id, row]));
    for (const id of batch) {
      const row = byId.get(id);
      if (!row) continue;
      entries.push(toEntry(row));
    }
  }
  return entries;
}

function frontMatter(entry: MdEntry): string {
  const fields: Array<[string, string | readonly string[] | null]> = [
    ['id', entry.id],
    ['tags', entry.tags],
    ['difficulty', entry.difficulty],
    ['source', entry.source_type],
    ['created_at', entry.created_at],
    ['updated_at', entry.updated_at],
  ];
  const lines = ['---'];
  for (const [key, value] of fields) {
    if (value === null) continue;
    lines.push(`${key}: ${JSON.stringify(value)}`);
  }
  lines.push('---', '');
  return lines.join('\n');
}

function render(entry: MdEntry, spaceName: string, categoryName: string): string {
  const lines = [
    `# ${entry.title}`,
    '',
    `- 空间：${spaceName}`,
    `- 分类：${categoryName}`,
    `- 状态：${entry.status}`,
  ];
  if (entry.difficulty) lines.push(`- 难度：${entry.difficulty}`);
  if (entry.tags.length > 0) lines.push(`- 标签：${entry.tags.join('、')}`);
  lines.push(
    `- 更新：${entry.updated_at}`,
    '',
    '## 问题',
    '',
    entry.question ?? '',
    '',
    '## 要点',
    '',
  );
  for (const point of entry.key_points) lines.push(`- ${point}`);
  lines.push('', '## 正文', '', entry.content_md ?? '', '');
  return lines.join('\n');
}

/**
 * 只读当前用户的空间、分类、条目。
 * 路径是 {空间}/{分类}/{标题}.md；没有分类时直接放在 {空间}/ 下。
 * 没有任何条目时返回空列表。空导出由 createExport 在预留配额前拒绝。
 */
export async function collectMarkdown(
  ctx: Ctx,
  scope: ExportScope,
  spaceId: string | null,
): Promise<{ name: string; data: Buffer }[]> {
  const spaces =
    scope === 'space'
      ? [await ownSpace(ctx, spaceId ?? '')]
      : await ctx.repo.listSpaces(ctx.userId);
  const loaded: Loaded[] = [];
  for (const space of spaces) {
    const cats = await ctx.repo.listCategories(ctx.userId, space.id);
    const catById = new Map(cats.map((c) => [c.id, c]));
    const ids = await entryIds(ctx, space.id);
    for (const entry of await entriesInOrder(ctx, ids)) {
      loaded.push({ entry, space, category: catById.get(entry.category_id) ?? null });
    }
  }

  const spaceRows = [...new Map(loaded.map((item) => [item.space.id, item.space])).values()].sort(
    byCreated,
  );
  const spaceUsed = new Set<string>();
  const spaceDir = new Map<string, string>();
  for (const space of spaceRows) spaceDir.set(space.id, allocate(spaceUsed, segment(space.name)));

  const catDir = new Map<string, string>();
  for (const space of spaceRows) {
    const cats = [
      ...new Map(
        loaded
          .filter((item) => item.space.id === space.id && item.category)
          .map((item) => [item.category!.id, item.category!]),
      ).values(),
    ].sort(byCreated);
    const used = new Set<string>();
    for (const cat of cats) catDir.set(cat.id, allocate(used, segment(cat.name)));
  }

  const groups = new Map<string, Loaded[]>();
  for (const item of loaded) {
    const spaceSeg = spaceDir.get(item.space.id)!;
    const catSeg = item.category ? catDir.get(item.category.id) : undefined;
    const parent = catSeg ? `${spaceSeg}/${catSeg}` : spaceSeg;
    const group = groups.get(parent) ?? [];
    group.push(item);
    groups.set(parent, group);
  }

  const files: { name: string; data: Buffer }[] = [];
  for (const [parent, group] of groups) {
    group.sort((a, b) => byCreated(a.entry, b.entry));
    const used = new Set<string>();
    for (const item of group) {
      const categoryName = item.category?.name ?? '未分类';
      files.push({
        name: `${parent}/${allocate(used, segment(item.entry.title))}.md`,
        data: Buffer.from(
          frontMatter(item.entry) + render(item.entry, item.space.name, categoryName),
          'utf8',
        ),
      });
    }
  }
  return files;
}
