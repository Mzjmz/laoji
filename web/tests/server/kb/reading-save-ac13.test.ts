/**
 * AC-13-1 / AC-13-2：读书沉淀走已合并的
 * POST /spaces/{id}/categories 与 /entries。
 * 读书空间来自跳过引导（系统空间、无默认分类）。不重复 organize 的 hint 用例。
 * 同名分类仍是 409，再存先读已有条数再追加，不覆盖旧条目。
 */
import { describe, expect, it } from 'vitest';
import * as entR from '@/app/api/v1/entries/[entryId]/route';
import * as entsR from '@/app/api/v1/entries/route';
import * as onbR from '@/app/api/v1/me/onboarding/route';
import * as catsR from '@/app/api/v1/spaces/[spaceId]/categories/route';
import * as spsR from '@/app/api/v1/spaces/route';
import { OTHER } from './helpers';
import { call, installMemDeps } from './route-helpers';

const st = installMemDeps();
const BOOK = '边界札记';
const OTHER_BOOK = '夜航手记';

type Cat = { id: string; space_id: string; name: string; entry_count: number };
type Note = { title: string; content: string };
type EntryBody = {
  id: string;
  space_id: string;
  category_id: string;
  title: string;
  content_md?: string;
  source_type: string;
  status: string;
  version: number;
};

function postCat(spaceId: string, name: string) {
  return call(catsR.POST, 'POST', { params: { spaceId }, body: { name } });
}

function postEntry(
  spaceId: string,
  categoryId: string,
  note: Note,
  source: 'reading' | 'manual' = 'reading',
) {
  return call(entsR.POST, 'POST', {
    body: {
      space_id: spaceId,
      category_id: categoryId,
      title: note.title,
      content_md: note.content,
      source_type: source,
      status: 'active',
    },
  });
}

async function readingSpace() {
  const r = await call(onbR.POST, 'POST', { body: { roles: [] } });
  expect(r.status).toBe(200);
  const spaces = r.body as unknown as {
    id: string;
    name: string;
    type: string;
    is_system: boolean;
  }[];
  expect(spaces).toEqual([
    expect.objectContaining({ name: '读书', type: 'reading', is_system: true }),
  ]);
  return spaces[0]!.id;
}

async function catsOf(spaceId: string) {
  const r = await call(catsR.GET, 'GET', { params: { spaceId } });
  expect(r.status).toBe(200);
  return r.body as unknown as Cat[];
}

async function entryOf(entryId: string) {
  const r = await call(entR.GET, 'GET', { params: { entryId } });
  expect(r.status).toBe(200);
  return r.body as unknown as EntryBody;
}

async function entriesOf(spaceId: string, categoryId: string) {
  const r = await call(entsR.GET, 'GET', {
    path: `/?space_id=${spaceId}&category_id=${categoryId}`,
  });
  expect(r.status).toBe(200);
  return (r.body as unknown as { items: EntryBody[] }).items;
}

async function addNotes(
  spaceId: string,
  categoryId: string,
  notes: Note[],
  source: 'reading' | 'manual' = 'reading',
) {
  const out: EntryBody[] = [];
  for (const note of notes) {
    const res = await postEntry(spaceId, categoryId, note, source);
    expect(res.status).toBe(201);
    const body = res.body as unknown as EntryBody;
    expect(body).toMatchObject({
      space_id: spaceId,
      category_id: categoryId,
      title: note.title,
      content_md: note.content,
      source_type: source,
      status: 'active',
    });
    out.push(body);
  }
  return out;
}

const FIRST: Note[] = [
  { title: '边界札记·观点', content: '把复杂度关在虚构的边界里。' },
  { title: '边界札记·金句', content: '先写下来，再问老己。' },
  { title: '边界札记·感悟', content: '这是虚构摘录，不是某本真书。' },
];

describe('读书沉淀 /spaces/{id}/categories + /entries', () => {
  it('AC-13-1 确认前读书空间没有该书分类；首次存入后分类以书名命名，条目 source=reading', async () => {
    const spaceId = await readingSpace();
    expect(await catsOf(spaceId)).toEqual([]);
    const created = await postCat(spaceId, BOOK);
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      name: BOOK,
      space_id: spaceId,
      entry_count: 0,
    });
    const categoryId = (created.body as unknown as Cat).id;
    const saved = await addNotes(spaceId, categoryId, FIRST);
    const cats = await catsOf(spaceId);
    expect(cats).toEqual([expect.objectContaining({ id: categoryId, name: BOOK, entry_count: 3 })]);
    const listed = await entriesOf(spaceId, categoryId);
    expect(listed).toHaveLength(3);
    expect(listed.every((e) => e.source_type === 'reading' && e.category_id === categoryId)).toBe(
      true,
    );
    expect(saved.map((e) => e.id).sort()).toEqual(listed.map((e) => e.id).sort());
  });

  it('AC-13-2 同一本书再存不新增分类，GET 返回已有条数，只追加且旧条目不变', async () => {
    const spaceId = await readingSpace();
    const categoryId = createdId(await postCat(spaceId, BOOK));
    const first = await addNotes(spaceId, categoryId, FIRST);
    const before = await catsOf(spaceId);
    expect(before).toHaveLength(1);
    expect(before[0]).toMatchObject({ id: categoryId, name: BOOK, entry_count: 3 });
    const snaps = [];
    for (const row of first) snaps.push(await entryOf(row.id));
    const more = await addNotes(spaceId, categoryId, [
      { title: '边界札记·再读', content: '第二次只追加这一条观点。' },
      { title: '边界札记·补记', content: '旧的三条还在原来的分类里。' },
    ]);
    const after = await catsOf(spaceId);
    expect(after).toEqual([
      expect.objectContaining({ id: categoryId, name: BOOK, entry_count: 5 }),
    ]);
    expect(after.filter((c) => c.name === BOOK)).toHaveLength(1);
    for (const snap of snaps) expect(await entryOf(snap.id)).toEqual(snap);
    expect(more.every((e) => !first.some((old) => old.id === e.id))).toBe(true);
    const listed = await entriesOf(spaceId, categoryId);
    expect(listed).toHaveLength(5);
    expect(first.every((old) => listed.some((e) => e.id === old.id))).toBe(true);
  });

  it('AC-13-1 另一本书在读书空间另建分类，原书条目仍留在原分类', async () => {
    const spaceId = await readingSpace();
    const firstId = createdId(await postCat(spaceId, BOOK));
    const first = await addNotes(spaceId, firstId, FIRST);
    const second = await postCat(spaceId, OTHER_BOOK);
    expect(second.status).toBe(201);
    const secondId = (second.body as unknown as Cat).id;
    expect(secondId).not.toBe(firstId);
    const added = await addNotes(spaceId, secondId, [
      { title: '夜航手记·观点', content: '虚构的夜航摘录，不进上一本书。' },
    ]);
    expect(added[0]).toMatchObject({
      space_id: spaceId,
      category_id: secondId,
      source_type: 'reading',
    });
    expect((await catsOf(spaceId)).map((c) => [c.name, c.entry_count])).toEqual([
      [BOOK, 3],
      [OTHER_BOOK, 1],
    ]);
    expect(await entriesOf(spaceId, firstId)).toHaveLength(3);
    for (const row of first) {
      expect(await entryOf(row.id)).toMatchObject({
        id: row.id,
        category_id: firstId,
        title: row.title,
        content_md: row.content_md,
      });
    }
  });

  it('AC-13-2 盲再建同名分类 409，已有条目与条数都不被替换', async () => {
    const spaceId = await readingSpace();
    const categoryId = createdId(await postCat(spaceId, BOOK));
    const first = await addNotes(spaceId, categoryId, FIRST);
    const again = await postCat(spaceId, BOOK);
    expect(again).toMatchObject({ status: 409, body: { code: 'CONFLICT_NAME_EXISTS' } });
    const trimmed = await postCat(spaceId, `  ${BOOK}  `);
    expect(trimmed.status).toBe(409);
    const cats = await catsOf(spaceId);
    expect(cats).toHaveLength(1);
    expect(cats[0]).toMatchObject({ id: categoryId, name: BOOK, entry_count: 3 });
    expect(await entryOf(first[0]!.id)).toMatchObject({
      id: first[0]!.id,
      title: first[0]!.title,
      content_md: first[0]!.content_md,
      category_id: categoryId,
      source_type: 'reading',
    });
  });

  it('AC-13-2 别的空间同名分类不计入这本书的已有条数', async () => {
    const spaceId = await readingSpace();
    const custom = await call(spsR.POST, 'POST', { body: { name: '杂记' } });
    expect(custom.status).toBe(201);
    const customId = (custom.body as unknown as { id: string }).id;
    const foreignId = createdId(await postCat(customId, BOOK));
    await addNotes(
      customId,
      foreignId,
      [
        { title: '杂记里的同名', content: '这不是读书空间。' },
        { title: '另一条杂记', content: '仍在自定义空间。' },
      ],
      'manual',
    );
    expect(await catsOf(spaceId)).toEqual([]);
    const categoryId = createdId(await postCat(spaceId, BOOK));
    expect(categoryId).not.toBe(foreignId);
    await addNotes(spaceId, categoryId, [{ title: '边界札记·观点', content: '只在读书空间。' }]);
    expect(await catsOf(spaceId)).toEqual([
      expect.objectContaining({ id: categoryId, name: BOOK, entry_count: 1 }),
    ]);
    expect((await catsOf(customId))[0]).toMatchObject({ id: foreignId, entry_count: 2 });
    expect((await entriesOf(spaceId, categoryId)).every((e) => e.source_type === 'reading')).toBe(
      true,
    );
  });

  it('AC-13-1 其他用户已有同名读书分类时，本人首次仍在自己的读书空间新建', async () => {
    const theirs = await st.repo.insertSpace({
      user_id: OTHER,
      name: '读书',
      type: 'reading',
      role_key: null,
      description: null,
      icon: null,
      sort: 0,
      is_system: true,
    });
    await st.repo.insertCategory({
      user_id: OTHER,
      space_id: theirs.id,
      parent_id: null,
      name: BOOK,
      sort: 0,
    });
    const spaceId = await readingSpace();
    expect(await catsOf(spaceId)).toEqual([]);
    expect((await call(catsR.GET, 'GET', { params: { spaceId: theirs.id } })).status).toBe(404);
    const categoryId = createdId(await postCat(spaceId, BOOK));
    const saved = await addNotes(spaceId, categoryId, [
      { title: '边界札记·观点', content: '只属于当前用户的读书空间。' },
    ]);
    expect(saved).toHaveLength(1);
    expect(await catsOf(spaceId)).toEqual([
      expect.objectContaining({ id: categoryId, name: BOOK, entry_count: 1 }),
    ]);
    expect(saved[0]).toMatchObject({ space_id: spaceId, source_type: 'reading' });
  });
});

function createdId(res: { status: number; body: Record<string, unknown> | null }) {
  expect(res.status).toBe(201);
  return (res.body as unknown as Cat).id;
}
