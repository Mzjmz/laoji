import { describe, expect, it, vi } from 'vitest';
import * as convR from '@/app/api/v1/conversations/route';
import * as msgR from '@/app/api/v1/conversations/[conversationId]/messages/route';
import { createSpace } from '@/server/kb/services/spaces';
import { memCtx, UID } from './helpers';
import { call, installMemDeps } from './route-helpers';

const st = installMemDeps();
const QUESTION = 'probe.user@fictional.test 提问正文不要进埋点';
const ANSWER = '回答正文ANSWERPROBE不要进埋点';

function asks() {
  return st.repo.events.filter((e) => e.name === 'qa_ask' || e.name === 'chat_send');
}
async function create(body: Record<string, unknown>) {
  const res = await call(convR.POST, 'POST', { body });
  expect(res.status).toBe(201);
  return String((res.body as { id: string }).id);
}
function send(id: string) {
  return call(msgR.POST, 'POST', { params: { conversationId: id }, body: { content: QUESTION } });
}

describe('qa_ask 与 chat_send', () => {
  it('AC-09-13 问答成功记 qa_ask，props 没有邮箱和正文', async () => {
    const ctx = memCtx(st.repo, UID, st.embedder, st.llm);
    const sp = await createSpace(ctx, { name: '范围空间' });
    const id = await create({
      type: 'qa',
      use_kb: false,
      space_scope: { mode: 'space', space_id: sp.id },
    });
    st.llm.deltas = [ANSWER];
    expect((await send(id)).status).toBe(200);
    expect(asks()).toEqual([
      expect.objectContaining({
        user_id: UID,
        name: 'qa_ask',
        props: { scope: 'space', citation_count: 0, no_kb_hit: false, status: 'ok' },
      }),
    ]);
    const text = JSON.stringify(asks());
    expect(text).not.toContain(QUESTION);
    expect(text).not.toContain(ANSWER);
    expect(text).not.toContain('@');
  });

  it('AC-09-13 无依据记 no_kb_hit，引用非法记 cite_invalid', async () => {
    st.llm.deltas = [ANSWER];
    const empty = await create({ type: 'qa', use_kb: true });
    expect((await send(empty)).status).toBe(200);
    expect(asks().at(-1)?.props).toEqual({
      scope: 'all',
      citation_count: 0,
      no_kb_hit: true,
      status: 'ok',
    });
    const bad = await create({ type: 'qa', use_kb: true });
    st.llm.fault = 'cite_invalid';
    expect((await send(bad)).status).toBe(200);
    expect(asks().at(-1)?.props).toEqual({
      scope: 'all',
      citation_count: 0,
      no_kb_hit: true,
      status: 'cite_invalid',
    });
    expect(JSON.stringify(asks())).not.toContain(QUESTION);
    expect(JSON.stringify(asks())).not.toContain(ANSWER);
  });

  it('AC-09-13 对话只记 use_kb，读书不记 qa_ask 或 chat_send', async () => {
    st.llm.deltas = [ANSWER];
    const on = await create({ type: 'chat', use_kb: true });
    const off = await create({ type: 'chat', use_kb: false });
    const reading = await create({ type: 'reading', book_title: '书' });
    expect((await send(on)).status).toBe(200);
    expect((await send(off)).status).toBe(200);
    expect((await send(reading)).status).toBe(200);
    expect(asks().map((e) => ({ name: e.name, props: e.props }))).toEqual([
      { name: 'chat_send', props: { use_kb: true } },
      { name: 'chat_send', props: { use_kb: false } },
    ]);
    expect(JSON.stringify(asks())).not.toContain(QUESTION);
    expect(JSON.stringify(asks())).not.toContain(ANSWER);
  });

  it('中断记 interrupted；模型未开始或写入失败都不打断回答', async () => {
    const cut = await create({ type: 'qa', use_kb: false });
    st.llm.fault = 'interrupt';
    st.llm.deltas = [ANSWER];
    expect((await send(cut)).status).toBe(200);
    expect(asks().at(-1)?.props).toMatchObject({ status: 'interrupted', citation_count: 0 });
    const early = await create({ type: 'chat', use_kb: false });
    st.llm.fault = 'upstream';
    const before = asks().length;
    expect((await send(early)).status).not.toBe(200);
    expect(asks()).toHaveLength(before);

    const id = await create({ type: 'chat', use_kb: true });
    st.llm.fault = 'ok';
    st.llm.deltas = [ANSWER];
    st.repo.insertEvents = async () => {
      throw new Error(`db down ${QUESTION}`);
    };
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const res = await send(id);
      expect(res.status).toBe(200);
      expect(res.text).toContain(ANSWER);
      const logged = spy.mock.calls.flat().join('\n');
      expect(logged).toContain('EVENT_WRITE_FAILED');
      expect(logged).toContain('chat_send');
      expect(logged).not.toContain(QUESTION);
      expect(logged).not.toContain('probe.user');
    } finally {
      spy.mockRestore();
    }
  });
});
