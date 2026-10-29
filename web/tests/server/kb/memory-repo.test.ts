import { describe, expect, it } from 'vitest';
import { MemoryRepo } from '@/server/kb/repo/memory';
import { UniqueViolation } from '@/server/kb/repo/types';

const U = 'u1';
const entry = (space_id: string, category_id: string, title: string) => ({
  user_id: U,
  space_id,
  category_id,
  title,
  question: null,
  key_points: [],
  content_md: null,
  tags: [],
  difficulty: null,
  source_type: 'manual' as const,
  source_ref_id: null,
  status: 'draft' as const,
});
async function seed() {
  const r = new MemoryRepo();
  const s = await r.insertSpace({
    user_id: U,
    name: '读书',
    type: 'custom',
    role_key: null,
    description: null,
    icon: null,
    sort: 0,
    is_system: false,
  });
  const c1 = await r.insertCategory({
    user_id: U,
    space_id: s.id,
    parent_id: null,
    name: 'A',
    sort: 0,
  });
  const c2 = await r.insertCategory({
    user_id: U,
    space_id: s.id,
    parent_id: null,
    name: 'B',
    sort: 1,
  });
  return { r, s, c1, c2 };
}

describe('MemoryRepo', () => {
  it('名称唯一：同用户空间、同空间分类重名 → UniqueViolation；软删后可复用', async () => {
    const { r, s, c1 } = await seed();
    await expect(
      r.insertCategory({ user_id: U, space_id: s.id, parent_id: null, name: 'A', sort: 2 }),
    ).rejects.toBeInstanceOf(UniqueViolation);
    await r.softDeleteCategory(U, c1.id);
    await expect(
      r.insertCategory({ user_id: U, space_id: s.id, parent_id: null, name: 'A', sort: 2 }),
    ).resolves.toMatchObject({ name: 'A' });
  });
  it('entries_max=null 不限制；有上限时超出返回 limit_exceeded', async () => {
    const { r, s, c1 } = await seed();
    expect(await r.getEntriesMax()).toBeNull();
    await r.insertEntryCapped(entry(s.id, c1.id, 'a'), null);
    expect(await r.insertEntryCapped(entry(s.id, c1.id, 'b'), 1)).toBe('limit_exceeded');
    expect(await r.countEntries(U, {})).toBe(1);
  });
  it('乐观锁：版本不符返回 null，成功 version+1', async () => {
    const { r, s, c1 } = await seed();
    const e = await r.insertEntry(entry(s.id, c1.id, 'a'));
    expect(await r.updateEntry(U, e.id, 2, { title: 'x' })).toBeNull();
    expect(await r.updateEntry(U, e.id, 1, { title: 'x' })).toMatchObject({
      title: 'x',
      version: 2,
    });
  });
  it('listEntries：title_asc 排序 + 游标分页', async () => {
    const { r, s, c1 } = await seed();
    for (const t of ['c', 'a', 'b']) await r.insertEntry(entry(s.id, c1.id, t));
    const p1 = await r.listEntries(U, { sort: 'title_asc', limit: 2 });
    expect(p1.map((e) => e.title)).toEqual(['a', 'b']);
    const last = p1[1];
    const p2 = await r.listEntries(U, {
      sort: 'title_asc',
      limit: 2,
      after: { key: last.title, id: last.id },
    });
    expect(p2.map((e) => e.title)).toEqual(['c']);
  });
  it('分类删除：move 迁移词条到目标分类；delete 软删词条', async () => {
    const { r, s, c1, c2 } = await seed();
    const e = await r.insertEntry(entry(s.id, c1.id, 'a'));
    await r.moveEntries(U, c1.id, c2.id);
    expect((await r.getEntry(U, e.id))?.category_id).toBe(c2.id);
    await r.softDeleteEntriesInCategory(U, c2.id);
    expect(await r.getEntry(U, e.id)).toBeNull();
  });
  it('reorderCategories：必须是该空间全部分类的排列', async () => {
    const { r, s, c1, c2 } = await seed();
    expect(await r.reorderCategories(U, s.id, [c1.id])).toBe(false);
    expect(await r.reorderCategories(U, s.id, [c2.id, c1.id])).toBe(true);
    expect((await r.listCategories(U, s.id)).map((c) => c.name)).toEqual(['B', 'A']);
  });
  it('软删空间级联到分类和词条；其他用户不可见', async () => {
    const { r, s, c1 } = await seed();
    await r.insertEntry(entry(s.id, c1.id, 'a'));
    expect(await r.listSpaces('u2')).toEqual([]);
    await r.softDeleteSpace(U, s.id);
    expect(await r.listSpaces(U)).toEqual([]);
    expect(await r.listCategories(U, s.id)).toEqual([]);
    expect(await r.countEntries(U, {})).toBe(0);
  });

  it('insertMessage 只写入 user_id 对得上的会话，对不上抛 db error 42501', async () => {
    const r = new MemoryRepo();
    const mine = await r.insertConversation({
      user_id: U,
      type: 'chat',
      title: '我的',
      use_kb: true,
      space_scope: { mode: 'all' },
      book_title: null,
      book_author: null,
    });
    const other = await r.insertConversation({
      user_id: 'u2',
      type: 'chat',
      title: '别人的',
      use_kb: false,
      space_scope: { mode: 'all' },
      book_title: null,
      book_author: null,
    });
    const row = (userId: string, conversationId: string, content: string) => ({
      conversation_id: conversationId,
      user_id: userId,
      role: 'user' as const,
      content,
      citations: [],
      no_kb_hit: false,
      card_type: null,
      card_payload: null,
      feedback: null,
      model: null,
      tokens_in: 1,
      tokens_out: 0,
      status: 'ok' as const,
    });
    const saved = await r.insertMessage(row(U, mine.id, '自己的'));
    expect(saved).toMatchObject({ conversation_id: mine.id, user_id: U, content: '自己的' });
    expect((await r.getConversation(U, mine.id))?.updated_at).toBe(saved.created_at);
    const theirs = await r.insertMessage(row('u2', other.id, '别人自己的'));
    expect(theirs.user_id).toBe('u2');
    await expect(r.insertMessage(row(U, other.id, '挂到别人'))).rejects.toThrow(/^db error 42501$/);
    await expect(r.insertMessage(row('u2', mine.id, '反挂'))).rejects.toThrow(/^db error 42501$/);
    await expect(r.insertMessage(row(U, 'missing', '没有会话'))).rejects.toThrow(
      /^db error 42501$/,
    );
    expect(r.messages.map((m) => m.content)).toEqual(['自己的', '别人自己的']);
    expect(await r.getConversation('u2', other.id)).toMatchObject({ title: '别人的' });
  });
});
