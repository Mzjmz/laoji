import { describe, expect, it } from 'vitest';
import * as oneR from '@/app/api/v1/conversations/[conversationId]/route';
import * as convR from '@/app/api/v1/conversations/route';
import * as msgR from '@/app/api/v1/conversations/[conversationId]/messages/route';
import type { EventRow } from '@/server/kb/repo/types';
import { createEntry } from '@/server/kb/services/entries';
import { createCategory, createSpace } from '@/server/kb/services/spaces';
import { UID, memCtx } from './helpers';
import { call, installMemDeps } from './route-helpers';

/**
 * AC-08-9 / AC-G-4，接在 Q8-01 的 qa_answer 之外。
 * cite_invalid 的内部记录是 repo.events 里 name=cite_invalid 的一行，
 * props 只许 message_id、entry_id、reason。不写用户原文，也不写条目正文。
 * 一条助手消息只记一条。对外 Message.status 保持 ok。
 */
const RECORD_KEYS = ['entry_id', 'message_id', 'reason'] as const;
/** 与 MockLlm fault=cite_invalid 返回的非法 id 相同。 */
const BOGUS_ENTRY = '00000000-0000-4000-8000-000000000000';
const DATE = '2026-10-28';
const LOG_METHODS = ['debug', 'error', 'info', 'log', 'warn'] as const;

const st = installMemDeps();
let n = 0;

function quota() {
  const row = st.repo.usage.get(`${UID}:${DATE}`)?.find((r) => r.key === 'qa_daily');
  return { used: row?.used ?? 0, reserved: row?.reserved ?? 0 };
}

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

function citeRecords(): EventRow[] {
  return st.repo.events.filter((e) => e.name === 'cite_invalid');
}

function assistant(conversationId: string) {
  return st.repo.messages.find(
    (m) => m.conversation_id === conversationId && m.role === 'assistant',
  );
}

async function create(body: Record<string, unknown>) {
  const res = await call(convR.POST, 'POST', { body });
  expect(res.status).toBe(201);
  return String((res.body as { id: string }).id);
}

function send(id: string, content: string) {
  return call(msgR.POST, 'POST', { params: { conversationId: id }, body: { content } });
}

async function seed(title: string, content_md: string) {
  n += 1;
  const ctx = memCtx(st.repo, UID, st.embedder, st.llm);
  const space = await createSpace(ctx, { name: `日志空间${n}` });
  const cat = await createCategory(ctx, space.id, { name: '分类' });
  const entry = await createEntry(ctx, {
    title,
    category_id: cat.id,
    status: 'active',
    content_md,
  });
  return entry.id;
}

function stringify(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/** 只包住一次请求，避免把夹具搭建时的输出算进日志。 */
async function withConsole(run: () => Promise<void>): Promise<string[]> {
  const lines: string[] = [];
  const restore = LOG_METHODS.map((name) => {
    const original = console[name].bind(console);
    console[name] = ((...args: unknown[]) => {
      lines.push(args.map(stringify).join(' '));
      original(...args);
    }) as typeof console.log;
    return () => {
      console[name] = original as typeof console.log;
    };
  });
  try {
    await run();
    return lines;
  } finally {
    for (const undo of restore) undo();
  }
}

function assertNoProbe(blob: string, probes: string[]) {
  for (const probe of probes) expect(blob).not.toContain(probe);
}

describe('cite_invalid 日志', () => {
  it('AC-08-9 非法 entry_id 时 Message.status 保持 ok，响应不含 cite_invalid', async () => {
    const title = 'USERPROBE_Q10_15_STATUS';
    await seed(title, 'BODYPROBE_Q10_15_STATUS');
    const id = await create({ type: 'qa', use_kb: true });
    st.llm.fault = 'cite_invalid';
    const bad = await send(id, title);
    expect(bad.status).toBe(200);
    expect(bad.text).not.toContain('cite_invalid');
    expect(eventsOf(bad.text).map((e) => e.event)).toEqual(['delta', 'delta', 'done']);
    expect(eventsOf(bad.text).at(-1)?.data).toMatchObject({ no_kb_hit: true });

    const saved = assistant(id);
    expect(saved).toMatchObject({ status: 'ok', citations: [], no_kb_hit: true });
    expect(saved?.status).not.toBe('cite_invalid');

    const got = await call(oneR.GET, 'GET', { params: { conversationId: id } });
    expect(got.status).toBe(200);
    expect(JSON.stringify(got.body)).not.toContain('cite_invalid');
    const messages = got.body?.messages as { role: string; status: string; citations: unknown[] }[];
    expect(messages.find((m) => m.role === 'assistant')).toMatchObject({
      status: 'ok',
      citations: [],
    });
    expect(quota()).toEqual({ used: 1, reserved: 0 });
  });

  it('AC-08-9 正文无 [n] 或 [n] 越界时 Message.status 保持 ok', async () => {
    const title = 'USERPROBE_Q10_15_MARK';
    const entryId = await seed(title, 'BODYPROBE_Q10_15_MARK');
    const missing = await create({ type: 'qa', use_kb: true });
    st.llm.fault = 'ok';
    st.llm.deltas = ['这段回答没有编号。'];
    st.llm.citations = [{ entry_id: entryId, snippet: title }];
    const noMark = await send(missing, title);
    expect(noMark.status).toBe(200);
    expect(noMark.text).not.toContain('cite_invalid');
    expect(assistant(missing)).toMatchObject({ status: 'ok', citations: [], no_kb_hit: true });

    const oob = await create({ type: 'qa', use_kb: true });
    st.llm.deltas = ['越界标记[9]。'];
    st.llm.citations = [{ entry_id: entryId, snippet: title }];
    const out = await send(oob, title);
    expect(out.status).toBe(200);
    expect(out.text).not.toContain('cite_invalid');
    expect(assistant(oob)).toMatchObject({ status: 'ok', citations: [], no_kb_hit: true });
    expect(quota()).toEqual({ used: 2, reserved: 0 });
  });

  it('AC-08-9 合法引用不产生 cite_invalid 记录，Message.status 为 ok', async () => {
    const title = '合法引用标题恰好用来检索';
    const entryId = await seed(title, '');
    const id = await create({ type: 'qa', use_kb: true });
    st.llm.fault = 'ok';
    st.llm.deltas = ['根据你的笔记，', '可以这样理解[1]。'];
    st.llm.citations = null;
    const res = await send(id, title);
    expect(res.status).toBe(200);
    expect(assistant(id)).toMatchObject({
      status: 'ok',
      no_kb_hit: false,
      citations: [{ entry_id: entryId, title, snippet: title }],
    });
    expect(citeRecords()).toEqual([]);
    expect(JSON.stringify(st.repo.events)).not.toContain('cite_invalid');
  });

  it('AC-08-9 AC-G-4 cite_invalid 路径的事件和 stdout 不含用户原文或条目正文', async () => {
    const user = 'USERPROBE_Q10_15_PRIV';
    const body = 'BODYPROBE_Q10_15_PRIV_条目正文不进日志';
    const snippet = 'SNIPPROBE_Q10_15_PRIV';
    await seed(user, body);
    const id = await create({ type: 'qa', use_kb: true });
    st.llm.fault = 'ok';
    st.llm.deltas = ['没有编号。'];
    st.llm.citations = [{ entry_id: BOGUS_ENTRY, snippet }];
    const lines = await withConsole(async () => {
      const res = await send(id, user);
      expect(res.status).toBe(200);
    });
    expect(assistant(id)?.status).toBe('ok');
    const blob = `${JSON.stringify(st.repo.events)}\n${lines.join('\n')}`;
    assertNoProbe(blob, [user, body, snippet]);
  });

  it.fails(
    'AC-08-9 每条消息恰好一条 cite_invalid 记录，且只含 message_id/entry_id/reason',
    async () => {
      // DEFECT: AC-08-9 sendMessage 在引用不合规时不写 cite_invalid 记录。
      // PRD v2.7 F08 要求内部记下 cite_invalid，§4.5 与开发规范 §8 禁止日志带正文。
      // 记录应落在 repo.events，name=cite_invalid，props 只有 message_id、entry_id、reason。
      // 一条助手消息一条，即使模型一次返回多条非法引用。当前 repo.events 仍为空。
      const firstUser = 'USERPROBE_Q10_15_REC_A';
      const firstBody = 'BODYPROBE_Q10_15_REC_A';
      await seed(firstUser, firstBody);
      const first = await create({ type: 'qa', use_kb: true });
      st.llm.fault = 'cite_invalid';
      st.llm.citations = null;
      const firstRes = await send(first, firstUser);
      expect(firstRes.status).toBe(200);
      const firstId = String(eventsOf(firstRes.text).at(-1)?.data.message_id);

      const secondUser = 'USERPROBE_Q10_15_REC_B';
      const secondBody = 'BODYPROBE_Q10_15_REC_B';
      const entryId = await seed(secondUser, secondBody);
      const second = await create({ type: 'qa', use_kb: true });
      st.llm.fault = 'ok';
      st.llm.deltas = ['这段回答没有编号。'];
      st.llm.citations = [{ entry_id: entryId, snippet: secondUser }];
      const secondRes = await send(second, secondUser);
      expect(secondRes.status).toBe(200);
      const secondId = String(eventsOf(secondRes.text).at(-1)?.data.message_id);

      const thirdUser = 'USERPROBE_Q10_15_REC_C';
      const thirdBody = 'BODYPROBE_Q10_15_REC_C';
      await seed(thirdUser, thirdBody);
      const third = await create({ type: 'qa', use_kb: true });
      const badA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
      const badB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
      st.llm.fault = 'ok';
      st.llm.deltas = ['两条非法引用仍只记一条。'];
      st.llm.citations = [
        { entry_id: badA, snippet: 'SNIPPROBE_Q10_15_A' },
        { entry_id: badB, snippet: 'SNIPPROBE_Q10_15_B' },
      ];
      const thirdRes = await send(third, thirdUser);
      expect(thirdRes.status).toBe(200);
      const thirdId = String(eventsOf(thirdRes.text).at(-1)?.data.message_id);

      expect(citeRecords()).toHaveLength(3);
      const byMessage = new Map(citeRecords().map((row) => [row.props.message_id, row]));
      expect(byMessage.size).toBe(3);

      const expectRow = (messageId: string, entry: string, probes: string[]) => {
        const row = byMessage.get(messageId);
        expect(row?.user_id).toBe(UID);
        expect(Object.keys(row?.props ?? {}).sort()).toEqual([...RECORD_KEYS].sort());
        expect(row?.props).toMatchObject({ message_id: messageId, entry_id: entry });
        const reason = row?.props.reason;
        expect(typeof reason).toBe('string');
        expect(reason).not.toBe('');
        const blob = JSON.stringify(row);
        assertNoProbe(blob, probes);
        expect(blob).not.toContain('SNIPPROBE');
      };
      expectRow(firstId, BOGUS_ENTRY, [firstUser, firstBody]);
      expectRow(secondId, entryId, [secondUser, secondBody]);
      expectRow(thirdId, badA, [thirdUser, thirdBody, 'SNIPPROBE_Q10_15_A', 'SNIPPROBE_Q10_15_B']);
    },
  );
});
