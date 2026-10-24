import { describe, expect, it } from 'vitest';
import * as oneR from '@/app/api/v1/conversations/[conversationId]/route';
import * as convR from '@/app/api/v1/conversations/route';
import * as msgR from '@/app/api/v1/conversations/[conversationId]/messages/route';
import type { MsgRole, MsgStatus } from '@/server/kb/repo/types';
import { createEntry } from '@/server/kb/services/entries';
import { createCategory, createSpace } from '@/server/kb/services/spaces';
import { UID, OTHER, memCtx } from './helpers';
import { TOKEN, call, installMemDeps } from './route-helpers';

const st = installMemDeps();
const MISSING = '44444444-4444-4444-8444-444444444444';
let n = 0;

function eventsOf(text: string) {
  return text
    .split('\n\n')
    .filter((b) => b.trim())
    .map((block) => {
      const event = block
        .split('\n')
        .find((l) => l.startsWith('event: '))
        ?.slice('event: '.length);
      const raw = block
        .split('\n')
        .find((l) => l.startsWith('data: '))
        ?.slice('data: '.length);
      return { event, data: raw ? (JSON.parse(raw) as Record<string, unknown>) : {} };
    });
}
function send(id: string, content: string) {
  return call(msgR.POST, 'POST', { params: { conversationId: id }, body: { content } });
}
async function seedEntry(title: string, content_md = '正文') {
  n += 1;
  const ctx = memCtx(st.repo, UID, st.embedder, st.llm);
  const sp = await createSpace(ctx, { name: `空间${n}` });
  const cat = await createCategory(ctx, sp.id, { name: '分类' });
  const entry = await createEntry(ctx, {
    title,
    category_id: cat.id,
    status: 'active',
    content_md,
  });
  return entry;
}

function msg(conversation_id: string, role: MsgRole, content: string, status: MsgStatus = 'ok') {
  return st.repo.insertMessage({
    conversation_id,
    user_id: UID,
    role,
    content,
    citations: [],
    no_kb_hit: false,
    card_type: null,
    card_payload: null,
    feedback: null,
    model: null,
    tokens_in: 0,
    tokens_out: 0,
    status,
  });
}

async function create(body: Record<string, unknown>) {
  const res = await call(convR.POST, 'POST', { body });
  expect(res.status).toBe(201);
  return res.body as {
    id: string;
    title: string | null;
    type: string;
    use_kb: boolean;
    book_title: string | null;
    book_author: string | null;
    space_scope: { mode: string; space_id?: string };
  };
}

describe('/conversations', () => {
  it('只认 Bearer；缺 type、超长 q、非法 cursor 与 limit → 400', async () => {
    expect((await call(convR.POST, 'POST', { token: null, body: { type: 'qa' } })).status).toBe(
      401,
    );
    const sneak = await call(convR.GET, 'GET', {
      token: null,
      path: '/?type=qa&access_token=tok-u1',
      headers: { 'x-access-token': TOKEN },
    });
    expect(sneak.status).toBe(401);
    expect(sneak.body).toMatchObject({ code: 'UNAUTHORIZED' });
    expect((await call(convR.POST, 'POST', { token: 'nope', body: { type: 'qa' } })).status).toBe(
      401,
    );
    expect((await call(convR.POST, 'POST', { body: {} })).body).toMatchObject({
      details: { field: 'type', reason: 'required' },
    });
    expect((await call(convR.GET, 'GET', { path: '/' })).body).toMatchObject({
      details: { field: 'type', reason: 'required' },
    });
    expect((await call(convR.GET, 'GET', { path: '/?type=qa&limit=0' })).status).toBe(400);
    expect((await call(convR.GET, 'GET', { path: '/?type=qa&limit=51' })).status).toBe(400);
    expect((await call(convR.GET, 'GET', { path: `/?type=qa&q=${'q'.repeat(101)}` })).status).toBe(
      400,
    );
    expect((await call(convR.GET, 'GET', { path: '/?type=qa&cursor=%%%' })).body).toMatchObject({
      details: { field: 'cursor', reason: 'invalid' },
    });
    expect((await call(oneR.GET, 'GET', { params: { conversationId: 'bad' } })).status).toBe(400);
    expect((await call(oneR.GET, 'GET', { params: { conversationId: MISSING } })).status).toBe(404);
    expect(
      (await call(oneR.DELETE, 'DELETE', { params: { conversationId: MISSING } })).status,
    ).toBe(404);
  });

  it('reading 必须有书名；chat/qa 不能带书名；范围不存在 → 400', async () => {
    expect((await call(convR.POST, 'POST', { body: { type: 'reading' } })).body).toMatchObject({
      details: { field: 'book_title', reason: 'required' },
    });
    expect(
      (await call(convR.POST, 'POST', { body: { type: 'chat', book_title: '书' } })).body,
    ).toMatchObject({
      details: { field: 'book_title', reason: 'not_allowed' },
    });
    expect(
      (await call(convR.POST, 'POST', { body: { type: 'qa', book_author: '作者' } })).status,
    ).toBe(400);
    expect((await call(convR.POST, 'POST', { body: { type: 'qa', use_kb: 'yes' } })).status).toBe(
      400,
    );
    const scope = await call(convR.POST, 'POST', {
      body: { type: 'qa', space_scope: { mode: 'space', space_id: MISSING } },
    });
    expect(scope.status).toBe(400);
    expect(scope.body).toMatchObject({
      details: { field: 'space_scope.space_id', reason: 'not_found' },
    });
    const reading = await create({ type: 'reading', book_title: '红楼梦', book_author: '曹雪芹' });
    expect(reading).toMatchObject({
      type: 'reading',
      use_kb: false,
      title: null,
      book_title: '红楼梦',
      book_author: '曹雪芹',
    });
    expect(reading.space_scope).toEqual({ mode: 'all' });
    const qa = await create({ type: 'qa', use_kb: true });
    expect(qa.use_kb).toBe(true);
  });

  it('列表按类型过滤，q 命中标题与消息，cursor 翻页', async () => {
    const first = await create({ type: 'qa' });
    const second = await create({ type: 'qa' });
    await create({ type: 'chat' });
    const page1 = await call(convR.GET, 'GET', { path: '/?type=qa&limit=1' });
    expect(page1.status).toBe(200);
    const items1 = page1.body?.items as { id: string }[];
    expect(items1.map((x) => x.id)).toEqual([second.id]);
    expect(typeof page1.body?.next_cursor).toBe('string');
    const page2 = await call(convR.GET, 'GET', {
      path: `/?type=qa&limit=1&cursor=${String(page1.body?.next_cursor)}`,
    });
    expect((page2.body?.items as { id: string }[]).map((x) => x.id)).toEqual([first.id]);
    expect(page2.body?.next_cursor).toBeNull();

    const titled = await create({ type: 'chat' });
    const patched = await call(oneR.PATCH, 'PATCH', {
      params: { conversationId: titled.id },
      body: { title: '  课堂笔记  ' },
    });
    expect(patched.body).toMatchObject({ title: '课堂笔记' });
    await msg(titled.id, 'user', '独特句子xyz');
    const byTitle = await call(convR.GET, 'GET', {
      path: `/?type=chat&q=${encodeURIComponent('课堂')}`,
    });
    expect((byTitle.body?.items as { id: string }[]).map((x) => x.id)).toEqual([titled.id]);
    const byMsg = await call(convR.GET, 'GET', { path: '/?type=chat&q=xyz' });
    expect((byMsg.body?.items as { id: string }[]).map((x) => x.id)).toEqual([titled.id]);
    const none = await call(convR.GET, 'GET', {
      path: `/?type=chat&q=${encodeURIComponent('没有')}`,
    });
    expect(none.body?.items).toEqual([]);
    expect(
      (
        await call(oneR.PATCH, 'PATCH', {
          params: { conversationId: titled.id },
          body: { title: '名'.repeat(51) },
        })
      ).status,
    ).toBe(400);
  });

  it('详情含消息且从旧到新，空 PATCH 返回当前，删除后 404', async () => {
    const c = await create({ type: 'qa' });
    await msg(c.id, 'user', '先');
    await msg(c.id, 'assistant', '后');
    const detail = await call(oneR.GET, 'GET', { params: { conversationId: c.id } });
    expect(detail.status).toBe(200);
    expect(detail.body).not.toHaveProperty('user_id');
    const messages = detail.body?.messages as Record<string, unknown>[];
    expect(messages.map((m) => m.content)).toEqual(['先', '后']);
    expect(messages[0]).not.toHaveProperty('model');
    expect(messages[0]).not.toHaveProperty('tokens_in');
    expect(messages[1]?.role).toBe('assistant');
    const same = await call(oneR.PATCH, 'PATCH', { params: { conversationId: c.id }, body: {} });
    expect(same.body).toMatchObject({ id: c.id, title: null });
    const removed = await call(oneR.DELETE, 'DELETE', { params: { conversationId: c.id } });
    expect(removed.status).toBe(204);
    expect(removed.body).toBeNull();
    expect((await call(oneR.GET, 'GET', { params: { conversationId: c.id } })).status).toBe(404);
    const left = await call(convR.GET, 'GET', { path: '/?type=qa' });
    expect(left.body?.items).toEqual([]);
  });

  it('别人的会话不可见', async () => {
    const foreign = await st.repo.insertConversation({
      user_id: OTHER,
      type: 'qa',
      title: '别人的',
      use_kb: false,
      space_scope: { mode: 'all' },
      book_title: null,
      book_author: null,
    });
    expect((await call(oneR.GET, 'GET', { params: { conversationId: foreign.id } })).status).toBe(
      404,
    );
    const list = await call(convR.GET, 'GET', { path: '/?type=qa' });
    expect(list.body?.items).toEqual([]);
  });

  it('AC-10-1 PATCH 标题 50 个码点成功，51 个含 emoji 或孤立代理项返回 400', async () => {
    const face = '😀';
    expect([...face]).toHaveLength(1);
    expect(face.length).toBe(2);
    const c = await create({ type: 'chat' });

    const fifty = '名'.repeat(50);
    const ok = await call(oneR.PATCH, 'PATCH', {
      params: { conversationId: c.id },
      body: { title: fifty },
    });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ title: fifty });

    const fiftyEmoji = `${'名'.repeat(49)}${face}`;
    expect([...fiftyEmoji]).toHaveLength(50);
    expect(fiftyEmoji.length).toBe(51);
    const okEmoji = await call(oneR.PATCH, 'PATCH', {
      params: { conversationId: c.id },
      body: { title: fiftyEmoji },
    });
    expect(okEmoji.status).toBe(200);
    expect(okEmoji.body).toMatchObject({ title: fiftyEmoji });

    const tooLong = `${fifty}${face}`;
    expect([...tooLong]).toHaveLength(51);
    const bad = await call(oneR.PATCH, 'PATCH', {
      params: { conversationId: c.id },
      body: { title: tooLong },
    });
    expect(bad.status).toBe(400);
    expect(bad.body).toMatchObject({ details: { field: 'title', reason: 'max_length_50' } });

    const lone = `${fifty}\uD83D`;
    expect([...lone]).toHaveLength(51);
    const badLone = await call(oneR.PATCH, 'PATCH', {
      params: { conversationId: c.id },
      body: { title: lone },
    });
    expect(badLone.status).toBe(400);
    expect(badLone.body).toMatchObject({ details: { field: 'title', reason: 'max_length_50' } });

    const still = await call(oneR.GET, 'GET', { params: { conversationId: c.id } });
    expect(still.body).toMatchObject({ title: fiftyEmoji });
  });

  it('AC-11-1 AC-G-11 读书书名或作者第 51 个码位 400，details.field 对齐', async () => {
    // U+20BB7 计 1 个码位、2 个 UTF-16 码元。第 51 个码位必须 400，正好 50 个码位仍可创建。
    const astral = '\u{20BB7}';
    const title51 = `${'书'.repeat(50)}${astral}`;
    const author51 = `${'人'.repeat(50)}${astral}`;
    expect([...title51].length).toBe(51);
    expect([...author51].length).toBe(51);
    const title = await call(convR.POST, 'POST', {
      body: { type: 'reading', book_title: title51, book_author: '虚构作者' },
    });
    expect(title.status).toBe(400);
    expect(title.body).toMatchObject({
      details: { field: 'book_title', reason: 'max_length_50' },
    });
    const author = await call(convR.POST, 'POST', {
      body: { type: 'reading', book_title: '虚构书名', book_author: author51 },
    });
    expect(author.status).toBe(400);
    expect(author.body).toMatchObject({
      details: { field: 'book_author', reason: 'max_length_50' },
    });
    expect(st.repo.conversations).toHaveLength(0);
    const title50 = `${'书'.repeat(49)}${astral}`;
    const author50 = `${'人'.repeat(49)}${astral}`;
    expect([...title50].length).toBe(50);
    expect(title50.length).toBe(51);
    const created = await create({
      type: 'reading',
      book_title: title50,
      book_author: author50,
    });
    expect(created.book_title).toBe(title50);
    expect(created.book_author).toBe(author50);
  });

  it('AC-10-2 会话中途 PATCH use_kb，下一轮立即生效', async () => {
    // 正文留空则嵌入文本等于问句，向量分才过 0.45；[1] 对准这一条引用。
    const entry = await seedEntry('开关条目', '');
    st.llm.citations = [{ entry_id: entry.id, snippet: '开关条目' }];
    st.llm.deltas = ['根据你的笔记，', '可以这样理解[1]。'];
    const c = await create({ type: 'chat', use_kb: false });
    expect(c.use_kb).toBe(false);

    const off = eventsOf((await send(c.id, '先关着')).text);
    expect(off.map((e) => e.event)).toEqual(['delta', 'delta', 'done']);
    expect(off.at(-1)?.data).toMatchObject({ no_kb_hit: false });
    const firstId = String(off.at(-1)?.data.message_id);

    const opened = await call(oneR.PATCH, 'PATCH', {
      params: { conversationId: c.id },
      body: { use_kb: true },
    });
    expect(opened.status).toBe(200);
    expect(opened.body).toMatchObject({ id: c.id, use_kb: true });
    const on = eventsOf((await send(c.id, '开关条目')).text);
    expect(on.map((e) => e.event)).toEqual(['delta', 'delta', 'citations', 'done']);
    expect(on.find((e) => e.event === 'citations')?.data.citations).toEqual([
      { entry_id: entry.id, title: '开关条目', snippet: '开关条目' },
    ]);
    expect(on.at(-1)?.data).toMatchObject({ no_kb_hit: false });

    const closed = await call(oneR.PATCH, 'PATCH', {
      params: { conversationId: c.id },
      body: { use_kb: false },
    });
    expect(closed.body).toMatchObject({ use_kb: false });
    const again = eventsOf((await send(c.id, '再关上')).text);
    expect(again.map((e) => e.event)).toEqual(['delta', 'delta', 'done']);
    expect(again.at(-1)?.data).toMatchObject({ no_kb_hit: false });

    const turns = st.repo.messages.filter(
      (m) => m.conversation_id === c.id && m.role === 'assistant',
    );
    expect(turns).toHaveLength(3);
    expect(turns[0]).toMatchObject({ id: firstId, citations: [], no_kb_hit: false });
    expect(turns[1]?.citations).toEqual([
      { entry_id: entry.id, title: '开关条目', snippet: '开关条目' },
    ]);
    expect(turns[1]?.no_kb_hit).toBe(false);
    expect(turns[2]).toMatchObject({ citations: [], no_kb_hit: false });
  });
});
