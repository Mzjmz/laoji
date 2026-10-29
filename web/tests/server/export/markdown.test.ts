import { describe, expect, it } from 'vitest';
import { collectMarkdown } from '@/server/export/markdown';
import { MemoryRepo } from '@/server/kb/repo/memory';
import type { EntryRow, SpaceRow } from '@/server/kb/repo/types';
import { UID, memCtx } from '../kb/helpers';

function uid(n: number): string {
  return `aaaaaaaa-aaaa-4aaa-8aaa-${n.toString(16).padStart(12, '0')}`;
}

async function addSpace(
  repo: MemoryRepo,
  userId: string,
  name: string,
  patch: Partial<SpaceRow> = {},
) {
  const row = await repo.insertSpace({
    user_id: userId,
    name,
    type: 'custom',
    role_key: null,
    description: null,
    icon: null,
    sort: 0,
    is_system: false,
  });
  Object.assign(row, patch);
  return row;
}

async function addCategory(repo: MemoryRepo, userId: string, spaceId: string, name: string) {
  return repo.insertCategory({
    user_id: userId,
    space_id: spaceId,
    parent_id: null,
    name,
    sort: 0,
  });
}

async function addEntry(
  repo: MemoryRepo,
  userId: string,
  spaceId: string,
  categoryId: string,
  title: string,
  patch: Partial<EntryRow> = {},
) {
  const row = await repo.insertEntry({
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
  });
  Object.assign(row, patch);
  return row;
}

function textOf(files: { name: string; data: Buffer }[], name: string): string {
  const file = files.find((item) => item.name === name);
  if (!file) throw new Error(`missing ${name}`);
  return file.data.toString('utf8');
}

describe('collectMarkdown', () => {
  it('空库、空空间、条目全部软删后返回空列表', async () => {
    const ctx = memCtx();
    expect(await collectMarkdown(ctx, 'all', null)).toEqual([]);

    const space = await addSpace(ctx.repo, UID, '空');
    expect(await collectMarkdown(ctx, 'all', null)).toEqual([]);
    expect(await collectMarkdown(ctx, 'space', space.id)).toEqual([]);

    const cat = await addCategory(ctx.repo, UID, space.id, '类');
    const entry = await addEntry(ctx.repo, UID, space.id, cat.id, '会删');
    await ctx.repo.softDeleteEntry(UID, entry.id);
    expect(await collectMarkdown(ctx, 'all', null)).toEqual([]);
    expect(await collectMarkdown(ctx, 'space', space.id)).toEqual([]);
  });

  it('路径是空间/分类/标题，目录名按 created_at、id 分配，条目按 created_at、id 升序', async () => {
    const ctx = memCtx();
    const early = await addSpace(ctx.repo, UID, '占位早', {
      name: '笔记',
      sort: 1,
      created_at: '2026-01-01T00:00:00.000Z',
    });
    const late = await addSpace(ctx.repo, UID, '占位晚', {
      name: '笔记',
      sort: 0,
      created_at: '2026-02-01T00:00:00.000Z',
    });
    const otherCat = await addCategory(ctx.repo, UID, late.id, '其他');
    await addEntry(ctx.repo, UID, late.id, otherCat.id, '别的', {
      created_at: '2026-02-02T00:00:00.000Z',
    });

    const catEarly = await addCategory(ctx.repo, UID, early.id, '查找');
    catEarly.created_at = '2026-01-02T00:00:00.000Z';
    const catLate = await addCategory(ctx.repo, UID, early.id, '临时');
    Object.assign(catLate, { name: '查找', created_at: '2026-01-03T00:00:00.000Z' });

    await addEntry(ctx.repo, UID, early.id, catEarly.id, '二分', {
      created_at: '2026-01-10T00:00:01.000Z',
    });
    await addEntry(ctx.repo, UID, early.id, catEarly.id, '二分', {
      created_at: '2026-01-10T00:00:02.000Z',
    });
    await addEntry(ctx.repo, UID, early.id, catLate.id, '乙', {
      id: uid(1),
      created_at: '2026-01-11T00:00:00.000Z',
    });
    await addEntry(ctx.repo, UID, early.id, catLate.id, '甲', {
      id: 'ffffffff-ffff-4fff-8fff-000000000002',
      created_at: '2026-01-11T00:00:00.000Z',
    });

    const files = await collectMarkdown(ctx, 'all', null);
    expect(files.map((file) => file.name)).toEqual([
      '笔记(2)/其他/别的.md',
      '笔记/查找(2)/乙.md',
      '笔记/查找(2)/甲.md',
      '笔记/查找/二分.md',
      '笔记/查找/二分(2).md',
    ]);
    expect(textOf(files, '笔记/查找/二分.md')).toContain('- 空间：笔记');
    expect(textOf(files, '笔记/查找/二分.md')).toContain('- 分类：查找');
    expect(textOf(files, '笔记/查找/二分.md')).toContain('# 二分');
    expect(textOf(files, '笔记(2)/其他/别的.md')).toContain('- 空间：笔记');
    expect(textOf(files, '笔记(2)/其他/别的.md')).toContain('- 分类：其他');
  });

  it('软删条目不导出；软删分类不作为目录，其下仍在的条目放在空间根并标未分类', async () => {
    const ctx = memCtx();
    const space = await addSpace(ctx.repo, UID, '工作');
    const kept = await addCategory(ctx.repo, UID, space.id, '留下分类');
    await addEntry(ctx.repo, UID, space.id, kept.id, '留下', { content_md: '留下正文' });
    const dropped = await addEntry(ctx.repo, UID, space.id, kept.id, '删条目', {
      content_md: '删掉的正文',
    });
    await ctx.repo.softDeleteEntry(UID, dropped.id);

    const goneCat = await addCategory(ctx.repo, UID, space.id, '删分类');
    await addEntry(ctx.repo, UID, space.id, goneCat.id, '还在', { content_md: '分类已删条目还在' });
    const goneEntry = await addEntry(ctx.repo, UID, space.id, goneCat.id, '一起删', {
      content_md: '分类和条目都删',
    });
    await ctx.repo.softDeleteEntry(UID, goneEntry.id);
    await ctx.repo.softDeleteCategory(UID, goneCat.id);

    const old = await addSpace(ctx.repo, UID, '旧空间');
    const oldCat = await addCategory(ctx.repo, UID, old.id, '旧分类');
    await addEntry(ctx.repo, UID, old.id, oldCat.id, '旧条目', { content_md: '旧空间正文' });
    await ctx.repo.softDeleteSpace(UID, old.id);

    const files = await collectMarkdown(ctx, 'all', null);
    // 目录按条目列表里第一次出现的顺序写入。还在的 created_at 更晚，created_desc 先遇到空间根。
    expect(files.map((file) => file.name)).toEqual(['工作/还在.md', '工作/留下分类/留下.md']);
    const joined = files.map((file) => file.data.toString('utf8')).join('\n');
    expect(joined).toContain('留下正文');
    expect(joined).toContain('分类已删条目还在');
    expect(joined).toContain('- 分类：未分类');
    expect(joined).not.toContain('删掉的正文');
    expect(joined).not.toContain('分类和条目都删');
    expect(joined).not.toContain('删分类');
    expect(joined).not.toContain('旧空间');
    expect(joined).not.toContain('旧分类');
    expect(joined).not.toContain('旧空间正文');
  });

  it('读书空间和 source=reading 会导出，特殊字符在正文原样、在文件名替换、在 front matter 用 JSON', async () => {
    const ctx = memCtx();
    const reading = await addSpace(ctx.repo, UID, '读书', { type: 'reading', is_system: true });
    const note = await addCategory(ctx.repo, UID, reading.id, '摘录');
    const rich = await addEntry(ctx.repo, UID, reading.id, note.id, '二分/查找*问?', {
      id: uid(9),
      question: '问 *什么* ？',
      key_points: ['`要点`', '1. 保持 *星号*'],
      content_md:
        '# 一级 **粗** _斜_ `码`\n[链](https://example.com/a_b)\n<script>alert(1)</script>',
      tags: ['a"b', 'c\\d', '甲、乙'],
      difficulty: 'junior',
      source_type: 'reading',
      status: 'active',
      created_at: '2026-03-01T00:00:00.000Z',
      updated_at: '2026-03-02T00:00:00.000Z',
    });
    const blank = await addEntry(ctx.repo, UID, reading.id, note.id, '空字段', {
      id: uid(10),
      status: 'draft',
      source_type: 'manual',
      created_at: '2026-03-03T00:00:00.000Z',
      updated_at: '2026-03-04T00:00:00.000Z',
    });
    const custom = await addSpace(ctx.repo, UID, '自定义');
    const misc = await addCategory(ctx.repo, UID, custom.id, '杂项');
    await addEntry(ctx.repo, UID, custom.id, misc.id, '另一条', {
      source_type: 'reading',
      content_md: '自定义空间里的读书条目',
      created_at: '2026-04-01T00:00:00.000Z',
    });

    const files = await collectMarkdown(ctx, 'all', null);
    expect(files.map((file) => file.name)).toEqual([
      '读书/摘录/二分_查找_问_.md',
      '读书/摘录/空字段.md',
      '自定义/杂项/另一条.md',
    ]);
    expect(textOf(files, '读书/摘录/二分_查找_问_.md')).toBe(
      [
        '---',
        `id: ${JSON.stringify(rich.id)}`,
        'tags: ["a\\"b","c\\\\d","甲、乙"]',
        'difficulty: "junior"',
        'source: "reading"',
        'created_at: "2026-03-01T00:00:00.000Z"',
        'updated_at: "2026-03-02T00:00:00.000Z"',
        '---',
        '# 二分/查找*问?',
        '',
        '- 空间：读书',
        '- 分类：摘录',
        '- 状态：active',
        '- 难度：junior',
        '- 标签：a"b、c\\d、甲、乙',
        '- 更新：2026-03-02T00:00:00.000Z',
        '',
        '## 问题',
        '',
        '问 *什么* ？',
        '',
        '## 要点',
        '',
        '- `要点`',
        '- 1. 保持 *星号*',
        '',
        '## 正文',
        '',
        '# 一级 **粗** _斜_ `码`',
        '[链](https://example.com/a_b)',
        '<script>alert(1)</script>',
        '',
      ].join('\n'),
    );
    expect(textOf(files, '读书/摘录/空字段.md')).toBe(
      [
        '---',
        `id: ${JSON.stringify(blank.id)}`,
        'tags: []',
        'source: "manual"',
        'created_at: "2026-03-03T00:00:00.000Z"',
        'updated_at: "2026-03-04T00:00:00.000Z"',
        '---',
        '# 空字段',
        '',
        '- 空间：读书',
        '- 分类：摘录',
        '- 状态：draft',
        '- 更新：2026-03-04T00:00:00.000Z',
        '',
        '## 问题',
        '',
        '',
        '',
        '## 要点',
        '',
        '',
        '## 正文',
        '',
        '',
        '',
      ].join('\n'),
    );
    const other = textOf(files, '自定义/杂项/另一条.md');
    expect(other).toContain('source: "reading"');
    expect(other).toContain('自定义空间里的读书条目');
    expect(other).toContain('- 空间：自定义');
  });
});
