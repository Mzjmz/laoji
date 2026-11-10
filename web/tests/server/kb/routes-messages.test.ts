import { describe, expect, it } from 'vitest';
import { wrapUser } from '@/lib/chat/api';
import * as oneR from '@/app/api/v1/conversations/[conversationId]/route';
import * as convR from '@/app/api/v1/conversations/route';
import * as msgR from '@/app/api/v1/conversations/[conversationId]/messages/route';
import * as fbR from '@/app/api/v1/messages/[messageId]/feedback/route';
import { shanghaiDayEnd } from '@/server/kb/clock';
import { COMMON_PROPS, EVENT_WHITELIST } from '@/server/kb/events/whitelist';
import type { UploadTextRow } from '@/server/kb/repo/types';
import { createEntry } from '@/server/kb/services/entries';
import { qaRateKey } from '@/server/kb/services/quota-hold';
import { createCategory, createSpace } from '@/server/kb/services/spaces';
import { OTHER, UID, memCtx } from './helpers';
import { TOKEN, call, installMemDeps } from './route-helpers';

const st = installMemDeps();
const DATE = '2026-10-28';
const MISSING = '44444444-4444-4444-8444-444444444444';
let n = 0;

function quota() {
  const row = st.repo.usage.get(`${UID}:${DATE}`)?.find((r) => r.key === 'qa_daily');
  return { used: row?.used ?? 0, reserved: row?.reserved ?? 0 };
}
function setQa(used: number, limit: number) {
  st.repo.quotaOverrides.set(UID, { qa_daily: limit });
  st.repo.usage.set(`${UID}:${DATE}`, [{ key: 'qa_daily', used, reserved: 0 }]);
}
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
async function create(body: Record<string, unknown>) {
  const res = await call(convR.POST, 'POST', { body });
  expect(res.status).toBe(201);
  return String((res.body as { id: string }).id);
}
function send(
  id: string,
  body: unknown,
  extra: { token?: string | null; headers?: Record<string, string>; path?: string } = {},
) {
  return call(msgR.POST, 'POST', { params: { conversationId: id }, body, ...extra });
}
async function seed(title: string, status: 'active' | 'draft' = 'active', content_md = '正文') {
  n += 1;
  const ctx = memCtx(st.repo, UID, st.embedder, st.llm);
  const sp = await createSpace(ctx, { name: `空间${n}` });
  const cat = await createCategory(ctx, sp.id, { name: '分类' });
  const entry = await createEntry(ctx, { title, category_id: cat.id, status, content_md });
  return { sp, entry: entry as { id: string; title: string } };
}
function addFile(p: Partial<UploadTextRow> & Pick<UploadTextRow, 'id'>) {
  st.repo.files.push({
    user_id: UID,
    purpose: 'reading',
    parse_status: 'done',
    extracted_text: '附件正文',
    file_deleted_at: null,
    ...p,
  });
}

describe('POST /conversations/{id}/messages', () => {
  it('导出 maxDuration 900；只认 Bearer', async () => {
    expect(msgR.maxDuration).toBe(900);
    const id = await create({ type: 'qa' });
    expect((await send(id, { content: '问' }, { token: null })).status).toBe(401);
    const sneak = await send(
      id,
      { content: '问' },
      {
        token: null,
        path: '/?access_token=tok-u1',
        headers: { 'x-access-token': 'tok-u1' },
      },
    );
    expect(sneak.status).toBe(401);
    expect(sneak.body).toMatchObject({ code: 'UNAUTHORIZED' });
    expect((await send(MISSING, { content: '问' })).status).toBe(404);
    expect((await send(id, {})).body).toMatchObject({
      details: { field: 'content', reason: 'required' },
    });
    expect(st.llm.calls).toBe(0);
  });

  it('use_kb 命中时 SSE 顺序为 delta、delta、citations、done', async () => {
    // 正文留空则嵌入文本等于问句，向量分才过 0.45；[1] 对准这一条引用。
    const { entry } = await seed('检索词', 'active', '');
    const id = await create({ type: 'qa', use_kb: true });
    st.llm.deltas = ['根据你的笔记，', '可以这样理解[1]。'];
    const res = await send(id, { content: '检索词' });
    expect(res.status).toBe(200);
    expect(res.body).toBeNull();
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const ev = eventsOf(res.text);
    expect(ev.map((e) => e.event)).toEqual(['delta', 'delta', 'citations', 'done']);
    expect(ev.some((e) => e.event === 'card')).toBe(false);
    expect(ev[2]?.data.citations).toEqual([
      { entry_id: entry.id, title: '检索词', snippet: '检索词' },
    ]);
    expect(ev[3]?.data).toMatchObject({ no_kb_hit: false, warn80: false, quota_remaining: 49 });
    expect(st.llm.lastReq?.scene).toBe('qa');
    const got = await call(oneR.GET, 'GET', { params: { conversationId: id } });
    expect(got.body).toMatchObject({ title: '检索词' });
    expect(got.body).not.toHaveProperty('user_id');
    const messages = got.body?.messages as {
      id: string;
      role: string;
      content: string;
      no_kb_hit: boolean;
    }[];
    expect(messages.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(st.llm.lastReq?.idempotency_key).toBe(messages[0]?.id);
    expect(messages[1]?.content).toBe('根据你的笔记，可以这样理解[1]。');
    expect(messages[1]?.no_kb_hit).toBe(false);
    expect(quota()).toEqual({ used: 1, reserved: 0 });

    // chat 打开 use_kb 且模型给出合法引用时也发 citations。不重复上面的标题、额度与 SSE 全序。
    st.llm.citations = [{ entry_id: entry.id, snippet: '检索词' }];
    const chatId = await create({ type: 'chat', use_kb: true });
    const chatRes = await send(chatId, { content: '检索词' });
    expect(chatRes.status).toBe(200);
    const chatEv = eventsOf(chatRes.text);
    expect(chatEv.map((e) => e.event)).toContain('citations');
    expect(chatEv.find((e) => e.event === 'citations')?.data.citations).toEqual([
      { entry_id: entry.id, title: '检索词', snippet: '检索词' },
    ]);
    expect(chatEv.at(-1)?.data).toMatchObject({ no_kb_hit: false });
  });

  it('cite_invalid 不发 citations，且 no_kb_hit=true；未开知识库则忽略引用', async () => {
    await seed('检索词');
    const id = await create({ type: 'qa', use_kb: true });
    st.llm.fault = 'cite_invalid';
    const bad = await send(id, { content: '检索词' });
    const ev = eventsOf(bad.text);
    expect(ev.map((e) => e.event)).toEqual(['delta', 'delta', 'done']);
    expect(ev[2]?.data).toMatchObject({ no_kb_hit: true });
    const asst = st.repo.messages.find((m) => m.role === 'assistant');
    expect(asst).toMatchObject({ no_kb_hit: true, citations: [], status: 'ok' });
    expect(quota()).toEqual({ used: 1, reserved: 0 });

    st.llm.fault = 'cite_invalid';
    const off = await create({ type: 'chat', use_kb: false });
    const plain = eventsOf((await send(off, { content: '随便问' })).text);
    expect(plain.map((e) => e.event)).toEqual(['delta', 'delta', 'done']);
    expect(plain[2]?.data).toMatchObject({ no_kb_hit: false });

    // use_kb 关闭时，模型仍回传合法引用也不发 citations，且不是无依据降级。
    st.llm.fault = 'ok';
    const { entry: cited } = await seed('仍被引用');
    st.llm.citations = [{ entry_id: cited.id, snippet: '仍被引用' }];
    for (const type of ['chat', 'qa'] as const) {
      const offId = await create({ type, use_kb: false });
      const res = await send(offId, { content: '仍被引用' });
      expect(res.status, type).toBe(200);
      const ignored = eventsOf(res.text);
      expect(
        ignored.map((e) => e.event),
        type,
      ).toEqual(['delta', 'delta', 'done']);
      expect(ignored.at(-1)?.data, type).toMatchObject({ no_kb_hit: false });
      const saved = st.repo.messages.find(
        (m) => m.conversation_id === offId && m.role === 'assistant',
      );
      expect(saved, type).toMatchObject({ citations: [], no_kb_hit: false, status: 'ok' });
    }
  });

  it('AC-08-9 cite_invalid 的 SSE 与详情 JSON 不含 cite_invalid，Message.status 为 ok', async () => {
    await seed('检索词');
    const id = await create({ type: 'qa', use_kb: true });
    st.llm.fault = 'cite_invalid';
    const bad = await send(id, { content: '检索词' });
    expect(bad.status).toBe(200);
    expect(bad.text).not.toContain('cite_invalid');
    expect(JSON.stringify(bad.body)).not.toContain('cite_invalid');
    const got = await call(oneR.GET, 'GET', { params: { conversationId: id } });
    expect(got.status).toBe(200);
    expect(JSON.stringify(got.body)).not.toContain('cite_invalid');
    const messages = got.body?.messages as {
      role: string;
      status: string;
      citations: unknown[];
      no_kb_hit: boolean;
    }[];
    const asst = messages.find((m) => m.role === 'assistant');
    expect(asst).toMatchObject({ status: 'ok', citations: [], no_kb_hit: true });
    expect(quota()).toEqual({ used: 1, reserved: 0 });
  });

  it('AC-08-9: cite_invalid 写入 repo.events（qa_answer.status=cite_invalid）', async () => {
    await seed('检索词');
    const id = await create({ type: 'qa', use_kb: true });
    st.llm.fault = 'cite_invalid';
    const bad = await send(id, { content: '检索词' });
    expect(bad.status).toBe(200);
    const spec = EVENT_WHITELIST.qa_answer;
    expect(spec?.source).not.toBe('client');
    const allowed = new Set<string>([...(spec?.props ?? []), ...COMMON_PROPS]);
    const tracked = st.repo.events.filter(
      (e) => e.name === 'qa_answer' && e.props.status === 'cite_invalid',
    );
    expect(tracked).toHaveLength(1);
    expect(tracked[0]).toMatchObject({
      user_id: UID,
      name: 'qa_answer',
      props: {
        status: 'cite_invalid',
        no_kb_hit: true,
        citation_count: 0,
        scope: 'all',
      },
    });
    for (const key of Object.keys(tracked[0]?.props ?? {})) {
      expect(allowed.has(key)).toBe(true);
    }
  });

  it('引用片段不在原文、或条目不在范围内，整组丢弃', async () => {
    const { entry } = await seed('范围内');
    const id = await create({ type: 'qa', use_kb: true });
    st.llm.citations = [{ entry_id: entry.id, snippet: '不存在的片段zzz' }];
    const snippet = eventsOf((await send(id, { content: '范围内' })).text);
    expect(snippet.map((e) => e.event)).toEqual(['delta', 'delta', 'done']);
    expect(snippet[2]?.data).toMatchObject({ no_kb_hit: true });

    n += 1;
    const ctx = memCtx(st.repo, UID, st.embedder, st.llm);
    const other = await createSpace(ctx, { name: `空间${n}` });
    const scoped = await create({
      type: 'qa',
      use_kb: true,
      space_scope: { mode: 'space', space_id: other.id },
    });
    st.llm.citations = [{ entry_id: entry.id, snippet: '范围内' }];
    const out = eventsOf((await send(scoped, { content: '范围内' })).text);
    expect(out.map((e) => e.event)).toEqual(['delta', 'delta', 'done']);
    expect(out[2]?.data).toMatchObject({ no_kb_hit: true });
  });

  it('草稿不被引用；向量失败时退回关键词仍可引用', async () => {
    await seed('草稿词', 'draft');
    const draftId = await create({ type: 'qa', use_kb: true });
    const draft = eventsOf((await send(draftId, { content: '草稿词' })).text);
    expect(draft.map((e) => e.event)).toEqual(['delta', 'delta', 'done']);
    expect(draft[2]?.data).toMatchObject({ no_kb_hit: true });

    // 15 字标题、正文空：关键词混合分 ≥0.35。vec=0 只因嵌入失败，不是两条都低于阈值。
    const kwTitle = '关键词回退仍然可以引用这条笔记';
    const { entry } = await seed(kwTitle, 'active', '');
    st.embedder.fail = true;
    st.llm.deltas = ['根据你的笔记，', '可以这样理解[1]。'];
    const id = await create({ type: 'qa', use_kb: true });
    const ev = eventsOf((await send(id, { content: kwTitle })).text);
    expect(ev.map((e) => e.event)).toEqual(['delta', 'delta', 'citations', 'done']);
    expect((ev[2]?.data.citations as { entry_id: string }[])[0]?.entry_id).toBe(entry.id);
  });

  it('done.warn80：额度 5 已用 3，本次结算首次到 80%', async () => {
    setQa(3, 5);
    // 问答省略 use_kb 时会检索。这条只锁 warn80，显式关掉以免空库把 no_kb_hit 变成 true。
    const id = await create({ type: 'qa', use_kb: false });
    const first = eventsOf((await send(id, { content: '一' })).text);
    expect(first.at(-1)?.data).toMatchObject({
      warn80: true,
      quota_remaining: 1,
      no_kb_hit: false,
    });
    const second = eventsOf((await send(id, { content: '二' })).text);
    expect(second.at(-1)?.data).toMatchObject({ warn80: false, quota_remaining: 0 });
    const third = await send(id, { content: '三' });
    expect(third.status).toBe(429);
    expect(third.body).toMatchObject({
      code: 'QUOTA_EXCEEDED',
      details: { key: 'qa_daily', limit: 5, remaining: 0, reset_at: shanghaiDayEnd(DATE) },
    });
    expect(st.llm.calls).toBe(2);
    expect(quota()).toEqual({ used: 5, reserved: 0 });
  });

  it('熔断、超时、上游错误不扣额度，保留用户消息', async () => {
    const id = await create({ type: 'qa' });
    const faults = [
      ['circuit_open', 503, 'AI_CIRCUIT_OPEN'],
      ['timeout', 504, 'AI_TIMEOUT'],
      ['upstream', 502, 'AI_UPSTREAM_ERROR'],
    ] as const;
    for (const [index, [fault, status, code]] of faults.entries()) {
      st.llm.fault = fault;
      st.llm.calls = 0;
      setQa(3, 5);
      const res = await send(id, { content: fault });
      expect(res.status).toBe(status);
      expect(res.body).toMatchObject({ code });
      expect(res.text.startsWith('event:')).toBe(false);
      expect(quota()).toEqual({ used: 3, reserved: 0 });
      expect(st.llm.calls).toBe(1);
      const users = st.repo.messages.filter((m) => m.role === 'user');
      expect(users).toHaveLength(index + 1);
      expect(users.at(-1)?.content).toBe(fault);
      expect(st.repo.messages.filter((m) => m.role === 'assistant')).toHaveLength(0);
      expect(st.repo.warns.get(`${UID}:${DATE}`) ?? []).not.toContain('qa_daily');
    }
  });

  it('调用方已断开仍保存问答并只扣一次', async () => {
    const id = await create({ type: 'chat' });
    setQa(0, 50);
    st.llm.calls = 0;
    st.llm.deltas = ['晚到的回答'];
    const ac = new AbortController();
    ac.abort();
    const req = new Request('http://x/', {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ content: '索引为什么能加快查找' }),
      signal: ac.signal,
    });
    const res = await msgR.POST(req, { params: Promise.resolve({ conversationId: id }) });
    const text = await res.text();
    expect(res.status).toBe(200);
    expect(text).toContain('晚到的回答');
    const got = await call(oneR.GET, 'GET', { params: { conversationId: id } });
    const messages = (got.body?.messages ?? []) as { role: string; content: string }[];
    expect(messages.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(messages[0]?.content).toBe('索引为什么能加快查找');
    expect(messages[1]?.content).toBe('晚到的回答');
    expect(quota()).toEqual({ used: 1, reserved: 0 });
    expect(st.llm.calls).toBe(1);
  });

  it('限流与额度用尽都不调用模型', async () => {
    const id = await create({ type: 'qa' });
    st.limited.add(qaRateKey(UID));
    const limited = await send(id, { content: '快' });
    expect(limited.status).toBe(429);
    expect(limited.body).toMatchObject({ code: 'RATE_LIMITED' });
    expect(limited.headers.get('retry-after')).toBe('7');
    expect(st.llm.calls).toBe(0);
    expect(quota()).toEqual({ used: 0, reserved: 0 });
    st.limited.clear();
    setQa(5, 5);
    const full = await send(id, { content: '满' });
    expect(full.body).toMatchObject({ code: 'QUOTA_EXCEEDED' });
    expect(st.llm.calls).toBe(0);
    expect(quota()).toEqual({ used: 5, reserved: 0 });
  });

  it('中断不扣额度；retry_of 该条可成功，成功消息再重试 → 409', async () => {
    setQa(3, 5);
    const id = await create({ type: 'qa' });
    st.llm.fault = 'interrupt';
    const res = await send(id, { content: '问到一半' });
    expect(res.status).toBe(200);
    const ev = eventsOf(res.text);
    expect(ev.map((e) => e.event)).toEqual(['delta', 'error']);
    expect(ev[1]?.data).toMatchObject({ code: 'AI_UPSTREAM_ERROR' });
    expect(quota()).toEqual({ used: 3, reserved: 0 });
    const asst = st.repo.messages.find((m) => m.role === 'assistant');
    expect(asst).toMatchObject({ status: 'interrupted', content: '根据你的笔记，' });
    st.llm.fault = 'ok';
    const retried = eventsOf((await send(id, { content: '再问', retry_of: asst?.id })).text);
    expect(retried.at(-1)?.event).toBe('done');
    expect(retried.at(-1)?.data).toMatchObject({ warn80: true, quota_remaining: 1 });
    expect(quota()).toEqual({ used: 4, reserved: 0 });
    const okId = st.repo.messages.find((m) => m.role === 'assistant' && m.status === 'ok')?.id;
    const again = await send(id, { content: '不行', retry_of: okId });
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({
      code: 'STATE_CONFLICT',
      details: { reason: 'not_interrupted' },
    });
    expect(st.llm.calls).toBe(2);
    const user = st.repo.messages.find((m) => m.role === 'user');
    expect((await send(id, { content: '用户消息', retry_of: user?.id })).status).toBe(409);
    expect((await send(id, { content: '没有', retry_of: MISSING })).status).toBe(404);
  });

  it('只保留最近 10 轮；qa 超过 1000 字 400，reading 可以更长', async () => {
    const id = await create({ type: 'qa' });
    // 11 个完整轮（h0..h21）。末尾没有孤立 user：没有 ok 回答跟着的 user 不进上下文。
    for (let i = 0; i < 22; i++) {
      await st.repo.insertMessage({
        conversation_id: id,
        user_id: UID,
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: `h${i}`,
        citations: [],
        no_kb_hit: false,
        card_type: null,
        card_payload: null,
        feedback: null,
        model: null,
        tokens_in: 0,
        tokens_out: 0,
        status: 'ok',
      });
    }
    expect((await send(id, { content: '啊'.repeat(1001) })).status).toBe(400);
    expect(st.llm.calls).toBe(0);
    const ok = await send(id, { content: 'newest' });
    expect(ok.status).toBe(200);
    const contents = st.llm.lastReq?.messages.map((m) => m.content) ?? [];
    expect(contents.includes('h0')).toBe(false);
    expect(contents.includes('h1')).toBe(false);
    expect(contents.includes('h2')).toBe(true);
    expect(contents.at(-1)).toBe(wrapUser('newest'));
    expect(st.llm.lastReq?.messages.filter((m) => m.role !== 'system')).toHaveLength(21);

    const reading = await create({ type: 'reading', book_title: '短书' });
    const long = await send(reading, { content: '阅'.repeat(1001) });
    expect(long.status).toBe(200);
    expect(eventsOf(long.text).at(-1)?.event).toBe('done');
  });

  it('AC-11-2 读书发送成功 scene 为 reading 且 qa_daily +1', async () => {
    const id = await create({ type: 'reading', book_title: '虚构笔记书', book_author: '虚构作者' });
    const res = await send(id, { content: '今天读到把复杂度关在边界里' });
    expect(res.status).toBe(200);
    expect(st.llm.lastReq?.scene).toBe('reading');
    expect(st.llm.calls).toBe(1);
    expect(quota()).toEqual({ used: 1, reserved: 0 });
    const ev = eventsOf(res.text);
    expect(ev.some((e) => e.event === 'card')).toBe(false);
    expect(ev.at(-1)?.event).toBe('done');
    expect(ev.at(-1)?.data).toMatchObject({ quota_remaining: 49 });
    const asst = st.repo.messages.find((m) => m.role === 'assistant');
    expect(asst).toMatchObject({ card_type: null, card_payload: null, status: 'ok' });
  });

  it('AC-G-11 读书笔记 20000 个码位可以通过', async () => {
    // 末位 U+20BB7：20000 个码位、20001 个 UTF-16 码元，仍须通过。再多 1 个码位则 400。
    const astral = '\u{20BB7}';
    const content = `${'笔'.repeat(19999)}${astral}`;
    expect([...content].length).toBe(20000);
    expect(content.length).toBe(20001);
    const id = await create({ type: 'reading', book_title: '长笔记书' });
    const res = await send(id, { content });
    expect(res.status).toBe(200);
    expect(eventsOf(res.text).at(-1)?.event).toBe('done');
    expect(st.llm.lastReq?.scene).toBe('reading');
    expect(st.llm.lastReq?.messages.at(-1)?.content).toBe(wrapUser(content));
    const user = st.repo.messages.find((m) => m.role === 'user');
    expect(user?.content).toBe(content);
    expect(quota()).toEqual({ used: 1, reserved: 0 });
    const over = `${content}笔`;
    expect([...over].length).toBe(20001);
    const rejected = await send(id, { content: over });
    expect(rejected.status).toBe(400);
    expect(rejected.body).toMatchObject({
      details: { field: 'content', reason: 'max_length_20000' },
    });
    expect(st.llm.calls).toBe(1);
    expect(quota()).toEqual({ used: 1, reserved: 0 });
  });

  it('附件未解析 409、已删除 404；超长 413', async () => {
    const id = await create({ type: 'chat' });
    addFile({ id: '33333333-3333-4333-8333-333333333331', parse_status: 'pending' });
    const pending = await send(id, {
      content: '看文件',
      file_ids: ['33333333-3333-4333-8333-333333333331'],
    });
    expect(pending.status).toBe(409);
    expect(pending.body).toMatchObject({ details: { reason: 'file_not_ready' } });
    addFile({
      id: '33333333-3333-4333-8333-333333333332',
      file_deleted_at: '2026-10-28T00:00:00Z',
    });
    expect(
      (await send(id, { content: '看文件', file_ids: ['33333333-3333-4333-8333-333333333332'] }))
        .status,
    ).toBe(404);
    expect(st.llm.calls).toBe(0);
    st.repo.quotaOverrides.set(UID, { max_input_chars: 5 });
    const big = await send(id, { content: '123456' });
    expect(big.status).toBe(413);
    expect(big.body).toMatchObject({ code: 'PAYLOAD_TOO_LARGE' });
    st.repo.quotaOverrides.set(UID, {});
    addFile({ id: '33333333-3333-4333-8333-333333333333', extracted_text: '附件正文' });
    const ok = await send(id, {
      content: '看文件',
      file_ids: ['33333333-3333-4333-8333-333333333333'],
    });
    expect(ok.status).toBe(200);
    expect(st.llm.lastReq?.messages.at(-1)?.content).toContain('附件正文');
  });

  it('AC-08-6(a): mode=categories 只引用 category_ids 内的条目', async () => {
    n += 1;
    const ctx = memCtx(st.repo, UID, st.embedder, st.llm);
    const sp = await createSpace(ctx, { name: `空间${n}` });
    const inside = await createCategory(ctx, sp.id, { name: '分类内' });
    const outside = await createCategory(ctx, sp.id, { name: '分类外' });
    // 两条标题都等于问句、正文留空：向量分过 0.45。只因 category_ids 才不引用分类外那条。[1] 对准这一条。
    const title = '分类内词条';
    const inEntry = (await createEntry(ctx, {
      title,
      category_id: inside.id,
      status: 'active',
      content_md: '',
    })) as { id: string };
    const outEntry = (await createEntry(ctx, {
      title,
      category_id: outside.id,
      status: 'active',
      content_md: '',
    })) as { id: string };
    st.llm.deltas = ['根据你的笔记，', '可以这样理解[1]。'];
    const id = await create({
      type: 'qa',
      use_kb: true,
      space_scope: { mode: 'categories', category_ids: [inside.id] },
    });
    const ev = eventsOf((await send(id, { content: title })).text);
    expect(ev.map((e) => e.event)).toEqual(['delta', 'delta', 'citations', 'done']);
    expect(ev[2]?.data.citations).toEqual([
      { entry_id: inEntry.id, title: '分类内词条', snippet: '分类内词条' },
    ]);
    expect(ev[3]?.data).toMatchObject({ no_kb_hit: false });
    const sys = st.llm.lastReq?.messages.find((m) => m.role === 'system')?.content ?? '';
    expect(sys).toContain(inEntry.id);
    expect(sys).not.toContain(outEntry.id);
  });

  it('AC-08-6(a): category_ids 范围外的 entry_id 整组丢弃', async () => {
    n += 1;
    const ctx = memCtx(st.repo, UID, st.embedder, st.llm);
    const sp = await createSpace(ctx, { name: `空间${n}` });
    const inside = await createCategory(ctx, sp.id, { name: '分类内' });
    const outside = await createCategory(ctx, sp.id, { name: '分类外' });
    const inEntry = (await createEntry(ctx, {
      title: '分类内词条',
      category_id: inside.id,
      status: 'active',
      content_md: '分类内正文',
    })) as { id: string };
    const outEntry = (await createEntry(ctx, {
      title: '分类外词条',
      category_id: outside.id,
      status: 'active',
      content_md: '分类外正文',
    })) as { id: string };
    const id = await create({
      type: 'qa',
      use_kb: true,
      space_scope: { mode: 'categories', category_ids: [inside.id] },
    });
    st.llm.citations = [
      { entry_id: inEntry.id, snippet: '分类内词条' },
      { entry_id: outEntry.id, snippet: '分类外词条' },
    ];
    const ev = eventsOf((await send(id, { content: '分类' })).text);
    expect(ev.map((e) => e.event)).toEqual(['delta', 'delta', 'done']);
    expect(ev.some((e) => e.event === 'citations')).toBe(false);
    expect(ev[2]?.data).toMatchObject({ no_kb_hit: true });
    const asst = st.repo.messages.filter((m) => m.role === 'assistant').at(-1);
    expect(asst).toMatchObject({ no_kb_hit: true, citations: [], status: 'ok' });
  });

  it('openapi file_ids maxItems=5：长度为 5 可用，6 个返回 400', async () => {
    const id = await create({ type: 'chat' });
    const ids = [1, 2, 3, 4, 5].map((i) => `55555555-5555-4555-8555-55555555555${i}`);
    ids.forEach((fid, i) => addFile({ id: fid, extracted_text: `附件正文${i + 1}` }));
    const ok = await send(id, { content: '看五个文件', file_ids: ids });
    expect(ok.status).toBe(200);
    expect(eventsOf(ok.text).at(-1)?.event).toBe('done');
    const prompt = st.llm.lastReq?.messages.at(-1)?.content ?? '';
    ids.forEach((_, i) => {
      expect(prompt).toContain(`【附件${i + 1}】\n附件正文${i + 1}`);
    });
    const calls = st.llm.calls;
    const bad = await send(id, {
      content: '看六个文件',
      file_ids: [...ids, '55555555-5555-4555-8555-555555555556'],
    });
    expect(bad.status).toBe(400);
    expect(bad.body).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: { field: 'file_ids', reason: 'max_items_5' },
    });
    expect(st.llm.calls).toBe(calls);
  });

  it('openapi file_ids：重复 id 去重后仍可用', async () => {
    const id = await create({ type: 'chat' });
    const a = '55555555-5555-4555-8555-555555555561';
    const b = '55555555-5555-4555-8555-555555555562';
    addFile({ id: a, extracted_text: '去重正文甲' });
    addFile({ id: b, extracted_text: '去重正文乙' });
    const res = await send(id, { content: '看重复文件', file_ids: [a, a, b] });
    expect(res.status).toBe(200);
    expect(eventsOf(res.text).at(-1)?.event).toBe('done');
    const prompt = st.llm.lastReq?.messages.at(-1)?.content ?? '';
    expect(prompt).toContain('【附件1】\n去重正文甲');
    expect(prompt).toContain('【附件2】\n去重正文乙');
    expect(prompt.match(/【附件/g)).toHaveLength(2);
    expect(prompt.match(/去重正文甲/g)).toHaveLength(1);
  });

  it('openapi file_ids：他人的 file_id 返回 404', async () => {
    const id = await create({ type: 'chat' });
    const fid = '55555555-5555-4555-8555-555555555571';
    addFile({ id: fid, user_id: OTHER, extracted_text: '他人正文' });
    const calls = st.llm.calls;
    const res = await send(id, { content: '看他人文件', file_ids: [fid] });
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ code: 'NOT_FOUND' });
    expect(st.llm.calls).toBe(calls);
  });
});

describe('PUT /messages/{id}/feedback', () => {
  it('up 然后清空为 204；缺参 400；不存在 404；无 Bearer 401', async () => {
    const id = await create({ type: 'qa' });
    const sent = eventsOf((await send(id, { content: '你好' })).text);
    const messageId = String(sent.at(-1)?.data.message_id);
    const up = await call(fbR.PUT, 'PUT', { params: { messageId }, body: { feedback: 'up' } });
    expect(up.status).toBe(204);
    expect(st.repo.messages.find((m) => m.id === messageId)?.feedback).toBe('up');
    const cleared = await call(fbR.PUT, 'PUT', { params: { messageId }, body: { feedback: null } });
    expect(cleared.status).toBe(204);
    expect(st.repo.messages.find((m) => m.id === messageId)?.feedback).toBeNull();
    expect((await call(fbR.PUT, 'PUT', { params: { messageId }, body: {} })).status).toBe(400);
    expect(
      (await call(fbR.PUT, 'PUT', { params: { messageId }, body: { feedback: 'bad' } })).status,
    ).toBe(400);
    expect(
      (await call(fbR.PUT, 'PUT', { params: { messageId: MISSING }, body: { feedback: 'down' } }))
        .status,
    ).toBe(404);
    expect(
      (
        await call(fbR.PUT, 'PUT', {
          params: { messageId },
          body: { feedback: 'down' },
          token: null,
        })
      ).status,
    ).toBe(401);
  });
});

describe('AC-10-1 会话标题', () => {
  async function titleOf(id: string) {
    const got = await call(oneR.GET, 'GET', { params: { conversationId: id } });
    expect(got.status).toBe(200);
    return got.body?.title;
  }

  it('AC-10-1 首条消息成功后会话有标题', async () => {
    const id = await create({ type: 'chat' });
    expect(await titleOf(id)).toBeNull();
    const sent = await send(id, { content: '怎么准备大数据面试' });
    expect(sent.status).toBe(200);
    expect(eventsOf(sent.text).at(-1)?.event).toBe('done');
    expect(await titleOf(id)).toBe('怎么准备大数据面试');
  });

  it('AC-10-1: 回退标题仍按 50 个码点截断，第 30 个应保留、第 31 个应切掉', async () => {
    const content = `${'甲'.repeat(29)}乙丙${'丁'.repeat(20)}`;
    expect([...content]).toHaveLength(51);
    const id = await create({ type: 'chat' });
    expect((await send(id, { content })).status).toBe(200);
    const title = String(await titleOf(id));
    expect(title).toBe(`${'甲'.repeat(29)}乙`);
    expect([...title]).toHaveLength(30);
    expect(title.endsWith('乙')).toBe(true);
    expect(title.includes('丙')).toBe(false);
  });

  it('AC-10-1: emoji 按 1 个码点计入时回退仍截到 50，应保留第 30 个码点并切掉第 31 个', async () => {
    const face = '😀';
    expect([...face]).toHaveLength(1);
    expect(face.length).toBe(2);
    const content = `${'甲'.repeat(29)}${face}丙${'丁'.repeat(20)}`;
    expect([...content]).toHaveLength(51);
    const id = await create({ type: 'chat' });
    expect((await send(id, { content })).status).toBe(200);
    const title = String(await titleOf(id));
    const expected = `${'甲'.repeat(29)}${face}`;
    expect(title).toBe(expected);
    expect([...title]).toHaveLength(30);
    expect(title.endsWith(face)).toBe(true);
    expect(title.includes('丙')).toBe(false);
  });

  it('AC-10-1 再发消息不覆盖已有标题', async () => {
    const id = await create({ type: 'chat' });
    expect((await send(id, { content: '第一句标题' })).status).toBe(200);
    expect(await titleOf(id)).toBe('第一句标题');
    expect((await send(id, { content: '第二句完全不同' })).status).toBe(200);
    expect(await titleOf(id)).toBe('第一句标题');
  });
});

function otherConversation() {
  return st.repo.insertConversation({
    user_id: OTHER,
    type: 'qa',
    title: '别人的会话',
    use_kb: false,
    space_scope: { mode: 'all' },
    book_title: null,
    book_author: null,
  });
}

describe('AC-G-5 别人的消息', () => {
  it('AC-G-5 用户 A 向用户 B 的会话发消息返回 404', async () => {
    const foreign = await otherConversation();
    const before = st.repo.messages.length;
    const missing = await send(MISSING, { content: '问' });
    const res = await send(foreign.id, { content: '偷看别人的会话' });
    expect(missing.status).toBe(404);
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ code: 'NOT_FOUND', message: missing.body?.message });
    expect(res.body).not.toHaveProperty('details');
    expect(res.text).not.toContain('别人的会话');
    expect(st.llm.calls).toBe(0);
    expect(st.repo.messages).toHaveLength(before);
    expect(st.repo.conversations.find((c) => c.id === foreign.id)).toMatchObject({
      user_id: OTHER,
      title: '别人的会话',
    });
  });

  it('AC-G-5 用户 A 对用户 B 的消息提交反馈返回 404', async () => {
    const foreign = await otherConversation();
    const message = await st.repo.insertMessage({
      conversation_id: foreign.id,
      user_id: OTHER,
      role: 'assistant',
      content: '别人的回答正文',
      citations: [],
      no_kb_hit: false,
      card_type: null,
      card_payload: null,
      feedback: null,
      model: null,
      tokens_in: 0,
      tokens_out: 0,
      status: 'ok',
    });
    const missing = await call(fbR.PUT, 'PUT', {
      params: { messageId: MISSING },
      body: { feedback: 'down' },
    });
    const res = await call(fbR.PUT, 'PUT', {
      params: { messageId: message.id },
      body: { feedback: 'up' },
    });
    expect(missing.status).toBe(404);
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ code: 'NOT_FOUND', message: missing.body?.message });
    expect(res.body).not.toHaveProperty('details');
    expect(res.text).not.toContain('别人的回答正文');
    expect(st.repo.messages.find((m) => m.id === message.id)).toMatchObject({
      feedback: null,
      content: '别人的回答正文',
      user_id: OTHER,
    });
  });

  it('AC-G-5 用户 A 用 retry_of 指向用户 B 的中断消息返回 404', async () => {
    const mine = await create({ type: 'qa' });
    const foreign = await otherConversation();
    const interrupted = await st.repo.insertMessage({
      conversation_id: foreign.id,
      user_id: OTHER,
      role: 'assistant',
      content: '别人说到一半',
      citations: [],
      no_kb_hit: false,
      card_type: null,
      card_payload: null,
      feedback: null,
      model: null,
      tokens_in: 0,
      tokens_out: 0,
      status: 'interrupted',
    });
    const before = st.repo.messages.length;
    const missing = await send(mine, { content: '没有', retry_of: MISSING });
    const res = await send(mine, { content: '接着说', retry_of: interrupted.id });
    expect(missing.status).toBe(404);
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ code: 'NOT_FOUND', message: missing.body?.message });
    expect(res.body).not.toHaveProperty('details');
    expect(res.text).not.toContain('别人说到一半');
    expect(st.llm.calls).toBe(0);
    expect(st.repo.messages).toHaveLength(before);
    expect(quota()).toEqual({ used: 0, reserved: 0 });
    expect(st.repo.messages.find((m) => m.id === interrupted.id)).toMatchObject({
      status: 'interrupted',
      content: '别人说到一半',
      user_id: OTHER,
      conversation_id: foreign.id,
    });
  });
});

/**
 * 已完成轮 = 一条 user 紧跟着一条 status=ok 的 assistant。
 * 正在发送的 user 不占名额。system 跳过，不算一轮。
 * 上下文 = 服务端系统提示 + 最近 10 个已完成轮 + 当前 user。
 */
async function seedTurn(
  conversationId: string,
  role: 'user' | 'assistant' | 'system',
  content: string,
  status: 'ok' | 'interrupted' | 'failed' = 'ok',
) {
  await st.repo.insertMessage({
    conversation_id: conversationId,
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

async function seedRounds(conversationId: string, count: number) {
  for (let i = 1; i <= count; i++) {
    const n = String(i).padStart(2, '0');
    await seedTurn(conversationId, 'user', `问${n}`);
    await seedTurn(conversationId, 'assistant', `答${n}`);
  }
}

function roundsDialogue(from: number, to: number, current: string) {
  const out: string[] = [];
  for (let i = from; i <= to; i++) {
    const n = String(i).padStart(2, '0');
    out.push(`user:问${n}`, `assistant:答${n}`);
  }
  out.push(`user:${current}`);
  return out;
}

function dialogueOf(messages: { role: string; content: string }[] | null | undefined) {
  return (messages ?? []).filter((m) => m.role !== 'system').map((m) => `${m.role}:${m.content}`);
}

describe('最近 10 个已完成轮', () => {
  it('AC-Q8-04-1: 中断助手进入了上下文，未按已完成轮排除', async () => {
    const id = await create({ type: 'chat' });
    await seedRounds(id, 1);
    st.llm.fault = 'interrupt';
    st.llm.deltas = ['半截回答'];
    const cut = await send(id, { content: '中断问' });
    expect(cut.status).toBe(200);
    expect(st.repo.messages.find((m) => m.status === 'interrupted')).toMatchObject({
      role: 'assistant',
      content: '半截回答',
    });
    st.llm.fault = 'ok';
    const next = await send(id, { content: '后续问' });
    expect(next.status).toBe(200);
    // 中断轮不是已完成轮，半截助手和未完成的 user 都不应进入 lastReq。
    expect(dialogueOf(st.llm.lastReq?.messages)).toEqual([
      'user:问01',
      'assistant:答01',
      `user:${wrapUser('后续问')}`,
    ]);
  });

  it('AC-Q8-04-2 刚好 10 个已完成轮都留在上下文', async () => {
    const id = await create({ type: 'chat' });
    await seedRounds(id, 10);
    const res = await send(id, { content: '当前问' });
    expect(res.status).toBe(200);
    const messages = st.llm.lastReq?.messages ?? [];
    expect(messages.filter((m) => m.role === 'system')).toHaveLength(1);
    expect(dialogueOf(messages)).toEqual(roundsDialogue(1, 10, wrapUser('当前问')));
    expect(dialogueOf(messages)).toContain('user:问01');
    expect(dialogueOf(messages)).toContain('assistant:答01');
  });

  it('AC-Q8-04-3 第 11 个已完成轮整轮挤掉最早一轮', async () => {
    const id = await create({ type: 'chat' });
    await seedRounds(id, 11);
    const res = await send(id, { content: '当前问' });
    expect(res.status).toBe(200);
    const dialogue = dialogueOf(st.llm.lastReq?.messages);
    expect(dialogue).toEqual(roundsDialogue(2, 11, wrapUser('当前问')));
    expect(dialogue).not.toContain('user:问01');
    expect(dialogue).not.toContain('assistant:答01');
    expect(dialogue[0]).toBe('user:问02');
  });

  it('AC-Q8-04-4 系统消息不占一轮', async () => {
    const id = await create({ type: 'chat' });
    for (let i = 1; i <= 10; i++) {
      const n = String(i).padStart(2, '0');
      await seedTurn(id, 'system', `旁白${n}`);
      await seedTurn(id, 'user', `问${n}`);
      if (i === 3) await seedTurn(id, 'system', '夹在轮中的系统消息');
      await seedTurn(id, 'assistant', `答${n}`);
    }
    await seedTurn(id, 'system', '结尾系统消息');
    const res = await send(id, { content: '当前问' });
    expect(res.status).toBe(200);
    const messages = st.llm.lastReq?.messages ?? [];
    expect(messages.filter((m) => m.role === 'system')).toHaveLength(1);
    expect(messages.some((m) => m.content.includes('旁白'))).toBe(false);
    expect(messages.some((m) => m.content.includes('夹在轮中'))).toBe(false);
    expect(messages.some((m) => m.content.includes('结尾系统'))).toBe(false);
    expect(dialogueOf(messages)).toEqual(roundsDialogue(1, 10, wrapUser('当前问')));
  });

  it('PR-2 M1 首个 delta 前失败留下的孤立 user 不进下一次上下文', async () => {
    const id = await create({ type: 'chat' });
    await seedRounds(id, 1);
    st.llm.fault = 'upstream';
    const failed = await send(id, { content: '失败的问' });
    expect(failed.status).toBe(502);
    expect(st.repo.messages.filter((m) => m.role === 'user').at(-1)?.content).toBe('失败的问');
    st.llm.fault = 'ok';
    const next = await send(id, { content: '接着问' });
    expect(next.status).toBe(200);
    const dialogue = dialogueOf(st.llm.lastReq?.messages);
    expect(dialogue).toEqual(['user:问01', 'assistant:答01', `user:${wrapUser('接着问')}`]);
    expect(dialogue.some((m) => m.includes('失败的问'))).toBe(false);
  });

  it('AC-Q8-04-5: 重试成功后上下文仍重复带上中断的脏轮', async () => {
    const id = await create({ type: 'chat' });
    await seedRounds(id, 1);
    st.llm.fault = 'interrupt';
    st.llm.deltas = ['半截回答'];
    const cut = await send(id, { content: '要重试的问题' });
    expect(cut.status).toBe(200);
    const interrupted = st.repo.messages.find((m) => m.status === 'interrupted');
    expect(interrupted).toMatchObject({ role: 'assistant', content: '半截回答' });
    st.llm.fault = 'ok';
    st.llm.deltas = ['重试后的完整回答'];
    const retried = await send(id, { content: '要重试的问题', retry_of: interrupted?.id });
    expect(retried.status).toBe(200);
    expect(eventsOf(retried.text).at(-1)?.event).toBe('done');
    const retryDialogue = dialogueOf(st.llm.lastReq?.messages);
    const after = await send(id, { content: '重试之后' });
    expect(after.status).toBe(200);
    expect({ retry: retryDialogue, after: dialogueOf(st.llm.lastReq?.messages) }).toEqual({
      retry: ['user:问01', 'assistant:答01', `user:${wrapUser('要重试的问题')}`],
      after: [
        'user:问01',
        'assistant:答01',
        'user:要重试的问题',
        'assistant:重试后的完整回答',
        `user:${wrapUser('重试之后')}`,
      ],
    });
  });
});
