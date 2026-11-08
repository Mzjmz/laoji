import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { collectMarkdown } from '@/server/export/markdown';
import { HttpError } from '@/server/http/respond';
import type { Ctx } from '@/server/kb/context';
import { MockEmbedder } from '@/server/kb/embed';
import { MockLlm } from '@/server/kb/llm';
import { MemoryRepo } from '@/server/kb/repo/memory';
import type { EntryRow, Repo, SpaceRow } from '@/server/kb/repo/types';
import { OTHER, UID, clock, memCtx } from '../kb/helpers';

/** 假仓库。collectMarkdown 只走空间、分类、条目这几条读路径。 */
function bareCtx(
  repo: Pick<
    Repo,
    'listSpaces' | 'getSpace' | 'listCategories' | 'listEntries' | 'getEntry' | 'getEntriesByIds'
  >,
): Ctx {
  return {
    repo: repo as Repo,
    clock,
    userId: UID,
    embedder: new MockEmbedder(),
    llm: new MockLlm(),
    rateLimit: async () => ({ ok: true, retryAfterSec: 0 }),
  };
}

function uid(n: number): string {
  return `aaaaaaaa-aaaa-4aaa-8aaa-${n.toString(16).padStart(12, '0')}`;
}

function seqId(n: number): string {
  return `bbbbbbbb-bbbb-4bbb-8bbb-${n.toString(16).padStart(12, '0')}`;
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

function spaceRow(id: string, name: string): SpaceRow {
  return {
    id,
    user_id: UID,
    name,
    type: 'custom',
    role_key: null,
    description: null,
    icon: null,
    sort: 0,
    is_system: false,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    deleted_at: null,
  };
}

function entryRow(id: string, title: string, createdAt: string, spaceId: string): EntryRow {
  return {
    id,
    user_id: UID,
    space_id: spaceId,
    category_id: uid(1),
    title,
    question: null,
    key_points: [],
    content_md: null,
    tags: [],
    difficulty: null,
    source_type: 'manual',
    source_ref_id: null,
    status: 'draft',
    embedding_status: 'pending',
    version: 1,
    created_at: createdAt,
    updated_at: createdAt,
    deleted_at: null,
  };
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

  it('文件名替换非法字符、去掉首尾空白和点、空名用 untitled、最长 80，重名按大小写不敏感追加序号', async () => {
    const ctx = memCtx();
    const dotted = await addSpace(ctx.repo, UID, '...');
    const dottedCat = await addCategory(ctx.repo, UID, dotted.id, '***');
    await addEntry(ctx.repo, UID, dotted.id, dottedCat.id, 't');

    const space = await addSpace(ctx.repo, UID, 'A/B');
    const cat = await addCategory(ctx.repo, UID, space.id, 'C:D');
    const titles = [
      '...',
      '   ',
      ' . .',
      'a'.repeat(90),
      `${'a'.repeat(80)}ZZZ`,
      'ReadMe',
      'readme',
      'README',
      '\u0001\u007f星',
      '..你好..',
      '  你好  ',
    ];
    for (const title of titles) await addEntry(ctx.repo, UID, space.id, cat.id, title);

    const files = await collectMarkdown(ctx, 'all', null);
    const eighty = 'a'.repeat(80);
    expect(files.map((file) => file.name)).toEqual([
      'untitled/___/t.md',
      'A_B/C_D/untitled.md',
      'A_B/C_D/untitled(2).md',
      'A_B/C_D/untitled(3).md',
      `A_B/C_D/${eighty}.md`,
      `A_B/C_D/${eighty}(2).md`,
      'A_B/C_D/ReadMe.md',
      'A_B/C_D/readme(2).md',
      'A_B/C_D/README(3).md',
      'A_B/C_D/__星.md',
      'A_B/C_D/你好.md',
      'A_B/C_D/你好(2).md',
    ]);
    expect(textOf(files, `A_B/C_D/${eighty}.md`)).toContain(`# ${'a'.repeat(90)}`);
    expect(textOf(files, 'A_B/C_D/__星.md')).toContain('# \u0001\u007f星');
    expect(textOf(files, 'A_B/C_D/untitled.md')).toContain('# ...');
    expect(textOf(files, 'A_B/C_D/你好.md')).toContain('# ..你好..');
  });

  it('超过一页的条目全部收录，并按 created_at 升序', async () => {
    const ctx = memCtx();
    const space = await addSpace(ctx.repo, UID, '翻页');
    const cat = await addCategory(ctx.repo, UID, space.id, '类');
    const titles: string[] = [];
    for (let i = 0; i < 51; i += 1) {
      const title = `n${String(i).padStart(2, '0')}`;
      titles.push(title);
      await addEntry(ctx.repo, UID, space.id, cat.id, title, { content_md: `正文${title}` });
    }
    const files = await collectMarkdown(ctx, 'space', space.id);
    expect(files.map((file) => file.name)).toEqual(titles.map((title) => `翻页/类/${title}.md`));
    expect(textOf(files, '翻页/类/n00.md')).toContain('正文n00');
    expect(textOf(files, '翻页/类/n50.md')).toContain('正文n50');
  });

  it('scope=space 只含该空间；他人、已删空间和不存在的空间不进入结果', async () => {
    const ctx = memCtx();
    const mine = await addSpace(ctx.repo, UID, '我的');
    const mineCat = await addCategory(ctx.repo, UID, mine.id, '类');
    await addEntry(ctx.repo, UID, mine.id, mineCat.id, '我的条目', { content_md: '只导出我的' });
    const other = await addSpace(ctx.repo, OTHER, '别人');
    const otherCat = await addCategory(ctx.repo, OTHER, other.id, '密');
    await addEntry(ctx.repo, OTHER, other.id, otherCat.id, '机密', { content_md: '不要出现' });
    const extra = await addSpace(ctx.repo, UID, '另一个');
    const extraCat = await addCategory(ctx.repo, UID, extra.id, '类');
    await addEntry(ctx.repo, UID, extra.id, extraCat.id, '另一条', { content_md: '另一个空间' });

    const one = await collectMarkdown(ctx, 'space', mine.id);
    expect(one.map((file) => file.name)).toEqual(['我的/类/我的条目.md']);
    expect(one[0].data.toString('utf8')).toContain('只导出我的');

    const all = await collectMarkdown(ctx, 'all', mine.id);
    const allText = all.map((file) => file.data.toString('utf8')).join('\n');
    expect(all.map((file) => file.name)).toEqual(['我的/类/我的条目.md', '另一个/类/另一条.md']);
    expect(allText).not.toContain('不要出现');
    expect(allText).not.toContain('机密');

    await expect(collectMarkdown(ctx, 'space', null)).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      details: { field: 'spaceId', reason: 'must_be_uuid' },
    });
    await expect(collectMarkdown(ctx, 'space', uid(99))).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(collectMarkdown(ctx, 'space', other.id)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('批次结果里没有的条目跳过，其它错误原样抛出', async () => {
    const space = spaceRow(uid(2), '库');
    const live = entryRow(uid(3), '留下', '2026-01-02T00:00:00.000Z', space.id);
    const ghost = entryRow(uid(4), '幽灵', '2026-01-03T00:00:00.000Z', space.id);
    const skipped = await collectMarkdown(
      bareCtx({
        listSpaces: async () => [space],
        getSpace: async () => space,
        listCategories: async () => [],
        listEntries: async () => [ghost, live],
        getEntry: async () => {
          throw new Error('getEntry');
        },
        getEntriesByIds: async (_user, ids) => (ids.includes(live.id) ? [live] : []),
      }),
      'all',
      null,
    );
    expect(skipped.map((file) => file.name)).toEqual(['库/留下.md']);
    expect(skipped[0].data.toString('utf8')).toContain('- 分类：未分类');
    expect(skipped[0].data.toString('utf8')).not.toContain('幽灵');

    await expect(
      collectMarkdown(
        bareCtx({
          listSpaces: async () => [space],
          getSpace: async () => space,
          listCategories: async () => [],
          listEntries: async () => [live],
          getEntry: async () => {
            throw new Error('getEntry');
          },
          getEntriesByIds: async () => {
            throw new HttpError('FORBIDDEN', 'no');
          },
        }),
        'all',
        null,
      ),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });

    await expect(
      collectMarkdown(
        bareCtx({
          listSpaces: async () => [space],
          getSpace: async () => space,
          listCategories: async () => [],
          listEntries: async () => [live],
          getEntry: async () => {
            throw new Error('getEntry');
          },
          getEntriesByIds: async () => {
            throw new Error('db down');
          },
        }),
        'all',
        null,
      ),
    ).rejects.toThrow('db down');
  });

  it('下一页游标与上一页相同则停止', async () => {
    const space = spaceRow(uid(5), '停');
    const rows = Array.from({ length: 51 }, (_, index) =>
      entryRow(
        seqId(index),
        `t${index}`,
        `2026-01-01T00:00:${String(index).padStart(2, '0')}.000Z`,
        space.id,
      ),
    );
    let calls = 0;
    const files = await collectMarkdown(
      bareCtx({
        listSpaces: async () => [space],
        getSpace: async () => space,
        listCategories: async () => [],
        listEntries: async () => {
          calls += 1;
          if (calls > 3) throw new Error('cursor loop');
          return rows;
        },
        getEntry: async () => {
          throw new Error('getEntry');
        },
        getEntriesByIds: async (_user, ids) => {
          const wanted = new Set(ids);
          return rows.filter((row) => wanted.has(row.id));
        },
      }),
      'all',
      null,
    );
    expect(calls).toBe(2);
    expect(files).toHaveLength(100);
    expect(files[0].name).toBe('停/t0.md');
    expect(files[1].name).toBe('停/t0(2).md');
  });

  it('游标一直变化时翻页停在 400 页', async () => {
    const space = spaceRow(uid(6), '多');
    let calls = 0;
    let gets = 0;
    const batchSizes: number[] = [];
    const files = await collectMarkdown(
      bareCtx({
        listSpaces: async () => [space],
        getSpace: async () => space,
        listCategories: async () => [],
        listEntries: async (_user, query) => {
          calls += 1;
          const start = (calls - 1) * 50;
          return Array.from({ length: query.limit }, (_, index) => {
            const n = start + index;
            return entryRow(
              seqId(n),
              `p${n}`,
              new Date(Date.UTC(2020, 0, 1) + n * 1000).toISOString(),
              space.id,
            );
          });
        },
        getEntry: async () => {
          gets += 1;
          return null;
        },
        getEntriesByIds: async (_user, ids) => {
          batchSizes.push(ids.length);
          return [];
        },
      }),
      'all',
      null,
    );
    expect(files).toEqual([]);
    expect(calls).toBe(400);
    expect(gets).toBe(0);
    expect(batchSizes).toHaveLength(200);
    expect(batchSizes.every((size) => size <= 100)).toBe(true);
  }, 30_000);

  it('种子 7701 的文件名和正文指纹（改前基线）', async () => {
    const ctx = memCtx();
    const rand = mulberry32(7701);
    const space = await addSpace(ctx.repo, UID, '种子', {
      created_at: '2026-01-01T00:00:00.000Z',
    });
    const catA = await addCategory(ctx.repo, UID, space.id, '甲');
    catA.created_at = '2026-01-02T00:00:00.000Z';
    const catB = await addCategory(ctx.repo, UID, space.id, '乙');
    catB.created_at = '2026-01-03T00:00:00.000Z';
    const diffs = ['junior', 'mid', 'senior'] as const;
    for (let i = 0; i < 1000; i += 1) {
      const roll = rand();
      const title =
        i % 40 === 0 ? `问/题:${i}` : i % 40 === 1 ? 'ReadMe' : `条${String(i).padStart(4, '0')}`;
      const patch: Partial<EntryRow> = {
        id: seqId(i),
        created_at: new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString(),
        updated_at: new Date(Date.UTC(2026, 2, 1) + i * 1000).toISOString(),
      };
      if (roll < 0.5) {
        patch.question = `问题${i}`;
        patch.key_points = [`要点${i}`];
        patch.content_md = `正文${i}\n甲、乙`;
        patch.tags = roll < 0.25 ? ['a"b', '甲、乙'] : [];
        patch.difficulty = diffs[i % 3];
        patch.source_type = roll < 0.25 ? 'reading' : 'manual';
        patch.status = roll < 0.1 ? 'draft' : 'active';
      }
      await addEntry(ctx.repo, UID, space.id, i % 2 === 0 ? catA.id : catB.id, title, patch);
    }
    const gone = await addEntry(ctx.repo, UID, space.id, catA.id, '已删', {
      id: seqId(1000),
      content_md: '删掉的正文SEED',
    });
    await ctx.repo.softDeleteEntry(UID, gone.id);

    let getEntryCalls = 0;
    const batches: string[][] = [];
    const origGet = ctx.repo.getEntry.bind(ctx.repo);
    const origBatch = ctx.repo.getEntriesByIds.bind(ctx.repo);
    ctx.repo.getEntry = async (userId, id) => {
      getEntryCalls += 1;
      return origGet(userId, id);
    };
    ctx.repo.getEntriesByIds = async (userId, ids) => {
      batches.push([...ids]);
      const rows = await origBatch(userId, ids);
      return [...rows].reverse();
    };

    const files = await collectMarkdown(ctx, 'all', null);
    const joined = files.map((file) => file.data.toString('utf8')).join('\n');
    expect(getEntryCalls).toBe(0);
    expect(batches.length).toBeGreaterThan(0);
    expect(batches.length).toBeLessThanOrEqual(10);
    expect(batches.every((batch) => batch.length > 0 && batch.length <= 100)).toBe(true);
    expect(batches.flat()).toHaveLength(1000);
    expect(batches[0]?.[0]).toBe(seqId(999));
    expect(batches[batches.length - 1]?.[batches[batches.length - 1].length - 1]).toBe(seqId(0));
    expect(files).toHaveLength(1000);
    expect(files[0]?.name).toBe('种子/乙/ReadMe.md');
    expect(files[files.length - 1]?.name).toBe('种子/甲/条0998.md');
    // 改前逐条 getEntry 对种子 7701 的文件名与正文 sha256。返回顺序打乱后仍须相同。
    expect(fingerprint(files)).toBe(
      '7ee4574b6bcce47d0f0edd446cdbee185d5217a1b419996812fb7ef8712db996',
    );
    expect(joined).not.toContain('删掉的正文SEED');
    expect(joined).not.toContain('# 已删');
  });

  it('两个空间各自成批，同一次 getEntriesByIds 不混 id', async () => {
    const ctx = memCtx();
    const batches: string[][] = [];
    const origBatch = ctx.repo.getEntriesByIds.bind(ctx.repo);
    ctx.repo.getEntry = async () => {
      throw new Error('getEntry');
    };
    ctx.repo.getEntriesByIds = async (userId, ids) => {
      batches.push([...ids]);
      return origBatch(userId, ids);
    };
    const left = await addSpace(ctx.repo, UID, '甲空');
    const right = await addSpace(ctx.repo, UID, '乙空');
    const leftCat = await addCategory(ctx.repo, UID, left.id, '类');
    const rightCat = await addCategory(ctx.repo, UID, right.id, '类');
    const leftIds: string[] = [];
    const rightIds: string[] = [];
    for (let i = 0; i < 60; i += 1) {
      leftIds.push((await addEntry(ctx.repo, UID, left.id, leftCat.id, `a${i}`)).id);
      rightIds.push((await addEntry(ctx.repo, UID, right.id, rightCat.id, `b${i}`)).id);
    }
    const files = await collectMarkdown(ctx, 'all', null);
    expect(files).toHaveLength(120);
    expect(batches).toHaveLength(2);
    const leftSet = new Set(leftIds);
    const rightSet = new Set(rightIds);
    for (const batch of batches) {
      expect(batch.length).toBeLessThanOrEqual(100);
      const inLeft = batch.every((id) => leftSet.has(id));
      const inRight = batch.every((id) => rightSet.has(id));
      expect(inLeft || inRight).toBe(true);
    }
  });
});

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function fingerprint(files: { name: string; data: Buffer }[]): string {
  const hash = createHash('sha256');
  for (const file of files) {
    hash.update(file.name);
    hash.update('\0');
    hash.update(file.data);
    hash.update('\0');
  }
  return hash.digest('hex');
}
