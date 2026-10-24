import 'server-only';
import { HttpError } from '@/server/http/respond';
import type { Ctx } from '@/server/kb/context';
import { getEntry, listEntries } from '@/server/kb/services/entries';
import { listCategories, listSpaces, ownSpace } from '@/server/kb/services/spaces';
import type { ExportScope } from './ports';

const PAGE = 50;
/** listEntries 单页最多 50，翻页上限防止游标异常时死循环。 */
const MAX_PAGES = 400;

function segment(name: string, id: string): string {
  const cleaned = name
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
  return `${cleaned.length > 0 ? cleaned : 'untitled'}-${id.slice(0, 8)}`;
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

function render(
  entry: {
    title: string;
    status: string;
    difficulty: string | null;
    tags: string[];
    updated_at: string;
    question?: string;
    key_points: string[];
    content_md?: string;
  },
  spaceName: string,
  categoryName: string,
): string {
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
 * 只通过 kb service 读当前用户的空间、分类、条目。
 * 没有任何条目时返回 README.md（空知识库不生成空 zip）。
 */
export async function collectMarkdown(
  ctx: Ctx,
  scope: ExportScope,
  spaceId: string | null,
): Promise<{ name: string; data: Buffer }[]> {
  const spaces =
    scope === 'space'
      ? [await ownSpace(ctx, spaceId ?? '')].map((s) => ({ id: s.id, name: s.name }))
      : (await listSpaces(ctx)).map((s) => ({ id: s.id, name: s.name }));
  const files: { name: string; data: Buffer }[] = [];
  for (const space of spaces) {
    const cats = await listCategories(ctx, space.id);
    const catName = new Map(cats.map((c) => [c.id, c.name]));
    const spaceSeg = segment(space.name, space.id);
    for (const id of await entryIds(ctx, space.id)) {
      let entry;
      try {
        entry = await getEntry(ctx, id);
      } catch (e) {
        if (e instanceof HttpError && e.code === 'NOT_FOUND') continue;
        throw e;
      }
      const category = catName.get(entry.category_id) ?? '未分类';
      const name = `${spaceSeg}/${segment(category, entry.category_id)}/${segment(entry.title, entry.id)}.md`;
      files.push({ name, data: Buffer.from(render(entry, space.name, category), 'utf8') });
    }
  }
  if (files.length === 0) {
    return [{ name: 'README.md', data: Buffer.from('本次导出没有条目。\n', 'utf8') }];
  }
  return files;
}
