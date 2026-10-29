import { beforeAll, describe, expect, it } from 'vitest';
import { server } from '@/mocks/node';
import { SupabaseCoreRepo } from '@/server/kb/repo/supabase';
import type { ConvType, ConversationRow, MessageRow } from '@/server/kb/repo/types';
import { gate, withUsers, type LocalDb } from './local';

/**
 * 真库：SupabaseChatRepo（经 SupabaseCoreRepo）。
 * insertConversation→getConversation；listConversations 按 type 过滤、updated_at/id 降序、游标；
 * updateConversation 改标题；softDeleteConversation 后 list/get 不再返回，再删返回 false；
 * insertMessage / listMessages 顺序、getMessage；
 * 用户 A 读写用户 B 的会话和消息被拒绝（RLS 或 null）。
 * 本人 user_id 写入别人的会话被拒绝（应用层核对会话归属，抛 db error 42501）。
 * setMessageFeedback：本人可设，他人调用不改行。
 * 没有本机 URL 时 gate() 跳过，不连接远程库。只清理本次创建的用户。
 */
const opened = gate();
const PAGE = 2;

function wait(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function convInput(userId: string, type: ConvType, title: string | null, book: string | null) {
  return {
    user_id: userId,
    type,
    title,
    use_kb: type === 'chat',
    space_scope: { mode: 'all' as const },
    book_title: book,
    book_author: book ? '作者' : null,
  };
}

function msgInput(
  userId: string,
  conversationId: string,
  content: string,
  role: 'user' | 'assistant',
) {
  return {
    conversation_id: conversationId,
    user_id: userId,
    role,
    content,
    citations: [] as MessageRow['citations'],
    no_kb_hit: false,
    card_type: null,
    card_payload: null,
    feedback: null,
    model: role === 'assistant' ? 'mock' : null,
    tokens_in: role === 'assistant' ? 3 : 1,
    tokens_out: role === 'assistant' ? 4 : 0,
    status: 'ok' as const,
  };
}

async function pageConversations(
  repo: SupabaseCoreRepo,
  userId: string,
  type: ConvType,
): Promise<{ rows: ConversationRow[]; pages: number }> {
  const rows: ConversationRow[] = [];
  let after: { key: string; id: string } | undefined;
  let pages = 0;
  for (let n = 0; n < 20; n += 1) {
    const page = await repo.listConversations(userId, {
      type,
      limit: PAGE,
      ...(after ? { after } : {}),
    });
    pages += 1;
    rows.push(...page);
    const last = page[page.length - 1];
    if (!last || page.length < PAGE) return { rows, pages };
    after = { key: last.updated_at, id: last.id };
  }
  throw new Error('cursor did not finish');
}

describe('会话与消息真库', () => {
  if (!opened.db) {
    it.skip(opened.skip, () => {});
    return;
  }
  const db: LocalDb = opened.db;
  beforeAll(() => {
    server.close();
  });

  it('写入后能读回，按类型过滤，按更新时间排序，游标翻页不丢不重', async () => {
    await withUsers(db, async ({ admin, a }) => {
      const repo = new SupabaseCoreRepo(a.client, admin);
      const qa = await repo.insertConversation(convInput(a.id, 'qa', '问答', null));
      const reading = await repo.insertConversation(convInput(a.id, 'reading', '读书', '数据仓库'));
      const titles = ['甲', '乙', '丙', '丁', '戊'];
      const chats: ConversationRow[] = [];
      for (const title of titles) {
        chats.push(await repo.insertConversation(convInput(a.id, 'chat', title, null)));
        await wait(30);
      }
      const first = chats[0];
      if (!first) throw new Error('chat');
      const got = await repo.getConversation(a.id, first.id);
      expect(got).toMatchObject({
        id: first.id,
        user_id: a.id,
        type: 'chat',
        title: '甲',
        use_kb: true,
        space_scope: { mode: 'all' },
        book_title: null,
        book_author: null,
        deleted_at: null,
      });
      expect(got?.created_at).toEqual(expect.any(String));
      expect(got?.updated_at).toEqual(expect.any(String));
      expect(await repo.getConversation(a.id, reading.id)).toMatchObject({
        type: 'reading',
        title: '读书',
        use_kb: false,
        book_title: '数据仓库',
        book_author: '作者',
      });

      expect(
        (await repo.listConversations(a.id, { type: 'qa', limit: 10 })).map((row) => row.id),
      ).toEqual([qa.id]);
      expect(
        (await repo.listConversations(a.id, { type: 'reading', limit: 10 })).map((row) => row.id),
      ).toEqual([reading.id]);
      expect(
        (await repo.listConversations(a.id, { type: 'chat', limit: 10 })).some(
          (row) => row.type !== 'chat',
        ),
      ).toBe(false);

      const bumped: ConversationRow[] = [];
      for (const row of chats) {
        await wait(30);
        const updated = await repo.updateConversation(a.id, row.id, { title: `${row.title}改` });
        expect(updated).toMatchObject({ id: row.id, title: `${row.title}改`, type: 'chat' });
        if (!updated) throw new Error('update');
        bumped.push(updated);
      }
      expect(await repo.getConversation(a.id, first.id)).toMatchObject({ title: '甲改' });
      expect(await repo.updateConversation(a.id, crypto.randomUUID(), { title: '无' })).toBeNull();

      const listed = await repo.listConversations(a.id, { type: 'chat', limit: 20 });
      expect(listed.map((row) => row.id)).toEqual([...bumped].reverse().map((row) => row.id));
      expect(listed.map((row) => row.title)).toEqual(['戊改', '丁改', '丙改', '乙改', '甲改']);
      for (let i = 1; i < listed.length; i += 1) {
        const prev = listed[i - 1];
        const cur = listed[i];
        if (!prev || !cur) throw new Error('order');
        expect(prev.updated_at > cur.updated_at).toBe(true);
      }

      const paged = await pageConversations(repo, a.id, 'chat');
      expect(paged.pages).toBe(3);
      expect(paged.rows.map((row) => row.id)).toEqual(listed.map((row) => row.id));
      expect(new Set(paged.rows.map((row) => row.id)).size).toBe(paged.rows.length);
    });
  }, 60_000);

  it('软删后列表和详情不再返回，再删返回 false', async () => {
    await withUsers(db, async ({ admin, a }) => {
      const repo = new SupabaseCoreRepo(a.client, admin);
      const kept = await repo.insertConversation(convInput(a.id, 'chat', '留下', null));
      const gone = await repo.insertConversation(convInput(a.id, 'qa', '删掉', null));
      expect(await repo.softDeleteConversation(a.id, gone.id)).toBe(true);
      expect(await repo.getConversation(a.id, gone.id)).toBeNull();
      expect(
        (await repo.listConversations(a.id, { type: 'qa', limit: 10 })).map((row) => row.id),
      ).toEqual([]);
      expect(
        (await repo.listConversations(a.id, { type: 'chat', limit: 10 })).map((row) => row.id),
      ).toEqual([kept.id]);
      expect(await repo.softDeleteConversation(a.id, gone.id)).toBe(false);
      expect(await repo.softDeleteConversation(a.id, crypto.randomUUID())).toBe(false);
      expect(await repo.updateConversation(a.id, gone.id, { title: '复活' })).toBeNull();
      const raw = await admin
        .from('conversation')
        .select('deleted_at,title')
        .eq('id', gone.id)
        .single();
      expect(raw.error).toBeNull();
      expect(raw.data?.deleted_at).toEqual(expect.any(String));
      expect(raw.data?.title).toBe('删掉');
      expect(await repo.getConversation(a.id, kept.id)).toMatchObject({ title: '留下' });
    });
  }, 60_000);

  it('消息按写入顺序读回，getMessage 对得上', async () => {
    await withUsers(db, async ({ admin, a }) => {
      const repo = new SupabaseCoreRepo(a.client, admin);
      const conv = await repo.insertConversation(convInput(a.id, 'chat', '会话', null));
      expect(await repo.listMessages(a.id, conv.id)).toEqual([]);
      expect(await repo.getMessage(a.id, crypto.randomUUID())).toBeNull();
      const plan = [
        msgInput(a.id, conv.id, '先', 'user'),
        msgInput(a.id, conv.id, '中', 'assistant'),
        msgInput(a.id, conv.id, '后', 'user'),
      ];
      const saved: MessageRow[] = [];
      for (const row of plan) {
        await wait(30);
        saved.push(await repo.insertMessage(row));
      }
      const listed = await repo.listMessages(a.id, conv.id);
      expect(listed.map((row) => row.id)).toEqual(saved.map((row) => row.id));
      expect(listed.map((row) => row.content)).toEqual(['先', '中', '后']);
      expect(listed.map((row) => row.role)).toEqual(['user', 'assistant', 'user']);
      for (let i = 1; i < listed.length; i += 1) {
        const prev = listed[i - 1];
        const cur = listed[i];
        if (!prev || !cur) throw new Error('order');
        const cmp = prev.created_at.localeCompare(cur.created_at) || prev.id.localeCompare(cur.id);
        expect(cmp).toBeLessThan(0);
      }
      const mid = saved[1];
      if (!mid) throw new Error('message');
      expect(await repo.getMessage(a.id, mid.id)).toMatchObject({
        id: mid.id,
        conversation_id: conv.id,
        user_id: a.id,
        role: 'assistant',
        content: '中',
        citations: [],
        no_kb_hit: false,
        card_type: null,
        card_payload: null,
        feedback: null,
        model: 'mock',
        tokens_in: 3,
        tokens_out: 4,
        status: 'ok',
      });
      expect(await repo.getConversation(a.id, conv.id)).toMatchObject({
        id: conv.id,
        title: '会话',
      });
    });
  }, 60_000);

  it('用户 A 读写用户 B 的会话和消息被拒绝', async () => {
    await withUsers(db, async ({ admin, a, b }) => {
      const repoA = new SupabaseCoreRepo(a.client, admin);
      const repoB = new SupabaseCoreRepo(b.client, admin);
      const aConv = await repoA.insertConversation(convInput(a.id, 'chat', '甲的', null));
      const aMsg = await repoA.insertMessage(msgInput(a.id, aConv.id, '甲的消息', 'user'));
      const bConv = await repoB.insertConversation(convInput(b.id, 'chat', '乙的', null));
      const bMsg = await repoB.insertMessage(msgInput(b.id, bConv.id, '乙的消息', 'assistant'));
      const bQa = await repoB.insertConversation(convInput(b.id, 'qa', '乙的问答', null));

      expect(await repoA.getConversation(a.id, bConv.id)).toBeNull();
      expect(await repoA.getConversation(b.id, bConv.id)).toBeNull();
      expect(await repoA.getConversation(b.id, bQa.id)).toBeNull();
      expect(
        (await repoA.listConversations(a.id, { type: 'chat', limit: 20 })).map((row) => row.id),
      ).toEqual([aConv.id]);
      expect(await repoA.listConversations(b.id, { type: 'chat', limit: 20 })).toEqual([]);
      expect(await repoA.listConversations(a.id, { type: 'qa', limit: 20 })).toEqual([]);
      expect(
        (await repoB.listConversations(b.id, { type: 'qa', limit: 20 })).map((row) => row.id),
      ).toEqual([bQa.id]);
      expect(await repoA.updateConversation(a.id, bConv.id, { title: '偷' })).toBeNull();
      expect(await repoA.updateConversation(b.id, bConv.id, { title: '偷' })).toBeNull();
      expect(await repoA.softDeleteConversation(a.id, bConv.id)).toBe(false);
      expect(await repoA.softDeleteConversation(b.id, bConv.id)).toBe(false);
      expect(await repoA.getMessage(a.id, bMsg.id)).toBeNull();
      expect(await repoA.getMessage(b.id, bMsg.id)).toBeNull();
      expect(await repoA.listMessages(a.id, bConv.id)).toEqual([]);
      expect(await repoA.listMessages(b.id, bConv.id)).toEqual([]);
      await expect(repoA.insertConversation(convInput(b.id, 'chat', '冒充', null))).rejects.toThrow(
        /^db error 42501$/,
      );
      await expect(
        repoA.insertMessage(msgInput(b.id, bConv.id, '冒充消息', 'user')),
      ).rejects.toThrow(/^db error 42501$/);

      const readConv = await a.client.from('conversation').select('id').eq('id', bConv.id);
      const updConv = await a.client
        .from('conversation')
        .update({ title: '偷' })
        .eq('id', bConv.id)
        .select('id');
      const delConv = await a.client.from('conversation').delete().eq('id', bConv.id).select('id');
      const insConv = await a.client
        .from('conversation')
        .insert(convInput(b.id, 'qa', '插入', null))
        .select('id');
      expect(readConv.error ?? updConv.error ?? delConv.error).toBeNull();
      expect([readConv.data, updConv.data, delConv.data]).toEqual([[], [], []]);
      expect(insConv.error?.code).toBe('42501');

      const readMsg = await a.client.from('message').select('id').eq('id', bMsg.id);
      const updMsg = await a.client
        .from('message')
        .update({ content: '偷' })
        .eq('id', bMsg.id)
        .select('id');
      const delMsg = await a.client.from('message').delete().eq('id', bMsg.id).select('id');
      const insMsg = await a.client
        .from('message')
        .insert(msgInput(b.id, bConv.id, '插入消息', 'user'))
        .select('id');
      expect(readMsg.error ?? updMsg.error ?? delMsg.error).toBeNull();
      expect([readMsg.data, updMsg.data, delMsg.data]).toEqual([[], [], []]);
      expect(insMsg.error?.code).toBe('42501');

      expect(await repoB.getConversation(b.id, bConv.id)).toMatchObject({
        title: '乙的',
        deleted_at: null,
      });
      expect(await repoB.getMessage(b.id, bMsg.id)).toMatchObject({ content: '乙的消息' });
      expect(await repoA.getConversation(a.id, aConv.id)).toMatchObject({ title: '甲的' });
      expect(await repoA.getMessage(a.id, aMsg.id)).toMatchObject({ content: '甲的消息' });
      expect(await repoB.getMessage(b.id, aMsg.id)).toBeNull();
      expect(await repoB.listMessages(b.id, aConv.id)).toEqual([]);
    });
  }, 60_000);

  it('用户 A 不能把本人消息写入用户 B 的会话', async () => {
    await withUsers(db, async ({ admin, a, b }) => {
      const repoA = new SupabaseCoreRepo(a.client, admin);
      const repoB = new SupabaseCoreRepo(b.client, admin);
      const bConv = await repoB.insertConversation(convInput(b.id, 'chat', '乙的', null));
      await expect(
        repoA.insertMessage(msgInput(a.id, bConv.id, '挂到别人会话', 'user')),
      ).rejects.toThrow(/^db error 42501$/);
      const leaked = await admin
        .from('message')
        .select('id')
        .eq('conversation_id', bConv.id)
        .eq('content', '挂到别人会话');
      expect(leaked.error).toBeNull();
      expect(leaked.data).toEqual([]);
      expect(await repoB.listMessages(b.id, bConv.id)).toEqual([]);
      expect(await repoB.getConversation(b.id, bConv.id)).toMatchObject({ title: '乙的' });
    });
  }, 60_000);

  it('本人可以设置消息反馈，他人设置不改行', async () => {
    await withUsers(db, async ({ admin, a, b }) => {
      const repoA = new SupabaseCoreRepo(a.client, admin);
      const repoB = new SupabaseCoreRepo(b.client, admin);
      const conv = await repoA.insertConversation(convInput(a.id, 'chat', '甲的', null));
      const msg = await repoA.insertMessage(msgInput(a.id, conv.id, '甲的回答', 'assistant'));
      expect(await repoA.setMessageFeedback(a.id, msg.id, 'up')).toBe(true);
      expect(await repoA.getMessage(a.id, msg.id)).toMatchObject({ feedback: 'up' });
      const storedUp = await admin.from('message').select('feedback').eq('id', msg.id).single();
      expect(storedUp.error).toBeNull();
      expect(storedUp.data?.feedback).toBe('up');

      expect(await repoB.setMessageFeedback(b.id, msg.id, 'down')).toBe(false);
      expect(await repoA.setMessageFeedback(b.id, msg.id, 'down')).toBe(false);
      const direct = await b.client
        .from('message')
        .update({ feedback: 'down' })
        .eq('id', msg.id)
        .select('id');
      expect(direct.error).toBeNull();
      expect(direct.data).toEqual([]);
      const storedStill = await admin.from('message').select('feedback').eq('id', msg.id).single();
      expect(storedStill.error).toBeNull();
      expect(storedStill.data?.feedback).toBe('up');

      expect(await repoA.setMessageFeedback(a.id, msg.id, 'down')).toBe(true);
      expect(await repoA.getMessage(a.id, msg.id)).toMatchObject({ feedback: 'down' });
      expect(await repoA.setMessageFeedback(a.id, msg.id, null)).toBe(true);
      const cleared = await admin.from('message').select('feedback').eq('id', msg.id).single();
      expect(cleared.error).toBeNull();
      expect(cleared.data?.feedback).toBeNull();
      expect(await repoA.setMessageFeedback(a.id, crypto.randomUUID(), 'up')).toBe(false);
    });
  }, 60_000);
});
