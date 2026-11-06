import { describe, expect, it } from 'vitest';
import * as oneR from '@/app/api/v1/conversations/[conversationId]/route';
import * as convR from '@/app/api/v1/conversations/route';
import * as msgR from '@/app/api/v1/conversations/[conversationId]/messages/route';
import { createEntry } from '@/server/kb/services/entries';
import { createCategory, createSpace } from '@/server/kb/services/spaces';
import { UID, memCtx } from './helpers';
import { call, installMemDeps } from './route-helpers';

const st = installMemDeps();
const TITLE = '检索词甲';

function eventsOf(text: string) {
  return text
    .split('\n\n')
    .filter((block) => block.trim())
    .map((block) => {
      const event = block
        .split('\n')
        .find((line) => line.startsWith('event: '))
        ?.slice('event: '.length);
      const raw = block
        .split('\n')
        .find((line) => line.startsWith('data: '))
        ?.slice('data: '.length);
      return { event, data: raw ? (JSON.parse(raw) as Record<string, unknown>) : {} };
    });
}

function systemPrompt() {
  return st.llm.lastReq?.messages.find((message) => message.role === 'system')?.content ?? '';
}

async function create(body: Record<string, unknown>) {
  const res = await call(convR.POST, 'POST', { body });
  expect(res.status).toBe(201);
  return res.body as { id: string; type: string; use_kb: boolean };
}

function send(id: string, content: string) {
  return call(msgR.POST, 'POST', { params: { conversationId: id }, body: { content } });
}

async function seed() {
  const ctx = memCtx(st.repo, UID, st.embedder, st.llm);
  const space = await createSpace(ctx, { name: '问答空间' });
  const category = await createCategory(ctx, space.id, { name: '分类' });
  const entry = (await createEntry(ctx, {
    title: TITLE,
    category_id: category.id,
    status: 'active',
    content_md: '',
  })) as { id: string };
  return entry;
}

function expectRetrieved(entryId: string) {
  const prompt = systemPrompt();
  expect(prompt).toContain('CITE_CANDIDATES:');
  expect(prompt).toContain(`${entryId}\t${TITLE}`);
}

function expectNotRetrieved(entryId: string) {
  const prompt = systemPrompt();
  expect(prompt).not.toContain('CITE_CANDIDATES:');
  expect(prompt).not.toContain(entryId);
}

describe('qa use_kb 对齐 F08', () => {
  it('省略 use_kb：qa 记 true 并检索出引用，chat 与 reading 记 false 且不检索', async () => {
    const entry = await seed();
    st.llm.deltas = ['根据你的笔记，', '可以这样理解[1]。'];
    const qa = await create({ type: 'qa' });
    expect(qa).toMatchObject({ type: 'qa', use_kb: true });
    const asked = await send(qa.id, TITLE);
    expect(asked.status).toBe(200);
    const ev = eventsOf(asked.text);
    expect(ev.map((item) => item.event)).toEqual(['delta', 'delta', 'citations', 'done']);
    expect(ev.find((item) => item.event === 'citations')?.data.citations).toEqual([
      { entry_id: entry.id, title: TITLE, snippet: TITLE },
    ]);
    expect(ev.at(-1)?.data).toMatchObject({ no_kb_hit: false });
    expectRetrieved(entry.id);
    const embeds = st.embedder.calls;

    const chat = await create({ type: 'chat' });
    expect(chat.use_kb).toBe(false);
    const plain = await send(chat.id, TITLE);
    expect(plain.status).toBe(200);
    expect(eventsOf(plain.text).map((item) => item.event)).toEqual(['delta', 'delta', 'done']);
    expect(eventsOf(plain.text).at(-1)?.data).toMatchObject({ no_kb_hit: false });
    expectNotRetrieved(entry.id);
    expect(st.embedder.calls).toBe(embeds);

    const reading = await create({ type: 'reading', book_title: '虚构书' });
    expect(reading.use_kb).toBe(false);
    const noted = await send(reading.id, '今天的笔记');
    expect(noted.status).toBe(200);
    expectNotRetrieved(entry.id);
    expect(st.embedder.calls).toBe(embeds);
  });

  it('qa 传入 false，或 PATCH 成 false，提问仍检索', async () => {
    const entry = await seed();
    st.llm.deltas = ['根据你的笔记，', '可以这样理解[1]。'];
    const created = await create({ type: 'qa', use_kb: false });
    expect(created.use_kb).toBe(false);
    const asked = await send(created.id, TITLE);
    expect(asked.status).toBe(200);
    expectRetrieved(entry.id);
    expect(st.embedder.calls).toBe(2);

    const opened = await create({ type: 'qa' });
    expect(opened.use_kb).toBe(true);
    const closed = await call(oneR.PATCH, 'PATCH', {
      params: { conversationId: opened.id },
      body: { use_kb: false },
    });
    expect(closed.status).toBe(200);
    expect(closed.body).toMatchObject({ id: opened.id, use_kb: false });
    const before = st.embedder.calls;
    const again = await send(opened.id, TITLE);
    expect(again.status).toBe(200);
    expect(st.embedder.calls).toBe(before + 1);
    expectRetrieved(entry.id);
  });

  it('AC-10-2 chat 缺省不检索，use_kb 为 true 时检索并带引用', async () => {
    const entry = await seed();
    st.llm.deltas = ['根据你的笔记，', '可以这样理解[1]。'];
    const off = await create({ type: 'chat', use_kb: false });
    expect(off.use_kb).toBe(false);
    const plain = await send(off.id, TITLE);
    expect(plain.status).toBe(200);
    expect(eventsOf(plain.text).some((item) => item.event === 'citations')).toBe(false);
    expectNotRetrieved(entry.id);

    const on = await create({ type: 'chat', use_kb: true });
    expect(on.use_kb).toBe(true);
    const cited = await send(on.id, TITLE);
    expect(cited.status).toBe(200);
    const ev = eventsOf(cited.text);
    expect(ev.map((item) => item.event)).toContain('citations');
    expect(ev.find((item) => item.event === 'citations')?.data.citations).toEqual([
      { entry_id: entry.id, title: TITLE, snippet: TITLE },
    ]);
    expectRetrieved(entry.id);
  });
});
