/**
 * 会话契约夹具。字段名对齐 openapi 2.3.6。
 * SSE 顺序与正文来自 routes-messages：命中是 delta、delta、citations、done；
 * 无依据与 cite_invalid 都是 delta、delta、done 且 done.no_kb_hit=true，线上不出现 cite_invalid；
 * 中断是 delta、error，GET 里 assistant.status=interrupted。
 * 标题规则同 messages.ts saveUser：折叠空白后取前 30 个码点。
 */
import type { components, operations } from '@/api/generated/schema';

export type Conversation = components['schemas']['Conversation'];
export type Message = components['schemas']['Message'];
export type Citation = components['schemas']['Citation'];
export type Scope = components['schemas']['Scope'];
export type ConvDetail =
  operations['getConversation']['responses'][200]['content']['application/json'];
export type ConversationPage =
  operations['listConversations']['responses'][200]['content']['application/json'];
type ErrorCode = components['schemas']['Error']['code'];

export type DeltaData = { text: string };
export type CitationsData = { citations: Citation[] };
export type CardData = {
  card_type: 'scope_confirm' | 'outline';
  card_payload: Message['card_payload'];
};
export type DoneData = {
  message_id: string;
  quota_remaining: number;
  no_kb_hit: boolean;
  warn80: boolean;
};
export type ErrorData = { code: ErrorCode; message: string };
export type SseEvent =
  | { event: 'delta'; data: DeltaData }
  | { event: 'citations'; data: CitationsData }
  | { event: 'card'; data: CardData }
  | { event: 'done'; data: DoneData }
  | { event: 'error'; data: ErrorData };

/** 与 sendMessage 描述里的 `{...}` 一一对应。多一个或少一个键，契约测试变红。 */
export const SSE_DATA_KEYS = {
  delta: ['text'],
  citations: ['citations'],
  card: ['card_type', 'card_payload'],
  done: ['message_id', 'quota_remaining', 'no_kb_hit', 'warn80'],
  error: ['code', 'message'],
} as const satisfies {
  [E in SseEvent['event']]: readonly (keyof Extract<SseEvent, { event: E }>['data'])[];
};

const SHANGHAI_MS = 8 * 60 * 60 * 1000;

export const IDS = {
  convHit: '11111111-1111-4111-8111-111111111111',
  convNoKb: '22222222-2222-4222-8222-222222222222',
  convCite: '33333333-3333-4333-8333-333333333333',
  convBreak: '44444444-4444-4444-8444-444444444444',
  convNew: '55555555-5555-4555-8555-555555555555',
  convOld: '66666666-6666-4666-8666-666666666666',
  convLong: '77777777-7777-4777-8777-777777777777',
  userHit: '88888888-8888-4888-8888-888888888881',
  asstHit: '88888888-8888-4888-8888-888888888882',
  userNoKb: '88888888-8888-4888-8888-888888888883',
  asstNoKb: '88888888-8888-4888-8888-888888888884',
  userCite: '88888888-8888-4888-8888-888888888885',
  asstCite: '88888888-8888-4888-8888-888888888886',
  userBreak: '88888888-8888-4888-8888-888888888887',
  asstBreak: '88888888-8888-4888-8888-888888888888',
  entry: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  space: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  unusedSpace: '00000000-0000-4000-8000-000000000000',
} as const;

/** MockLlm 默认两段增量。中断只发出第一段。 */
export const DELTA_1 = '根据你的笔记，';
export const DELTA_2 = '可以这样理解。';
export const ANSWER = `${DELTA_1}${DELTA_2}`;
export const UPSTREAM_MESSAGE = '模型服务出错，请重试';
export const FIRST_SENTENCE = '怎么准备大数据面试';
export const LONG_SOURCE = `${'甲'.repeat(29)}乙丙${'丁'.repeat(20)}`;
export const OLDER_TITLE = '更早的虚构会话';
const CREATED = '2026-10-24T02:00:00.000Z';

export function titleFromFirstSentence(content: string): string {
  return [...content.trim().replace(/\s+/g, ' ')].slice(0, 30).join('');
}

export const LONG_TITLE = titleFromFirstSentence(LONG_SOURCE);

/** 北京时间当天（或偏移若干天）的某个钟点，用来把列表分成今天 / 更早。 */
export function shanghaiIso(dayOffset: number, hour = 12): string {
  const shifted = new Date(Date.now() + SHANGHAI_MS);
  const utc = Date.UTC(
    shifted.getUTCFullYear(),
    shifted.getUTCMonth(),
    shifted.getUTCDate() + dayOffset,
    hour,
    0,
    0,
  );
  return new Date(utc - SHANGHAI_MS).toISOString();
}

export function encodeCursor(updatedAt: string, id: string): string {
  return Buffer.from(JSON.stringify({ k: updatedAt, i: id })).toString('base64url');
}

const SCOPE_ALL: Scope = {
  mode: 'all',
  space_id: IDS.unusedSpace,
  category_ids: [],
};
const SCOPE_SPACE: Scope = {
  mode: 'space',
  space_id: IDS.space,
  category_ids: [],
};

export const HIT_CITE: Citation = {
  entry_id: IDS.entry,
  title: '检索词',
  snippet: '检索词',
};

function message(over: Partial<Message> & Pick<Message, 'id' | 'role' | 'content'>): Message {
  return {
    citations: [],
    no_kb_hit: false,
    card_type: null,
    card_payload: null,
    feedback: null,
    status: 'ok',
    created_at: CREATED,
    ...over,
  };
}

function conversation(
  over: Partial<Conversation> & Pick<Conversation, 'id' | 'title' | 'updated_at'>,
): Conversation {
  return {
    type: 'chat',
    use_kb: false,
    space_scope: SCOPE_ALL,
    book_title: null,
    book_author: null,
    ...over,
  };
}

/** 与服务端 sse() 相同：每个事件一块，块之间空行。 */
export function encodeSse(events: SseEvent[]): string {
  return events.map((e) => `event: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`).join('');
}

function done(messageId: string, noKbHit: boolean): DoneData {
  return {
    message_id: messageId,
    quota_remaining: 49,
    no_kb_hit: noKbHit,
    warn80: false,
  };
}

export const sseHit: SseEvent[] = [
  { event: 'delta', data: { text: DELTA_1 } },
  { event: 'delta', data: { text: DELTA_2 } },
  { event: 'citations', data: { citations: [HIT_CITE] } },
  { event: 'done', data: done(IDS.asstHit, false) },
];

export const sseNoKb: SseEvent[] = [
  { event: 'delta', data: { text: DELTA_1 } },
  { event: 'delta', data: { text: DELTA_2 } },
  { event: 'done', data: done(IDS.asstNoKb, true) },
];

/** cite_invalid 与无依据共用这条线：不发 citations，done.no_kb_hit=true，正文不含 cite_invalid。 */
export const sseCiteInvalid: SseEvent[] = [
  { event: 'delta', data: { text: DELTA_1 } },
  { event: 'delta', data: { text: DELTA_2 } },
  { event: 'done', data: done(IDS.asstCite, true) },
];

export const sseInterrupted: SseEvent[] = [
  { event: 'delta', data: { text: DELTA_1 } },
  { event: 'error', data: { code: 'AI_UPSTREAM_ERROR', message: UPSTREAM_MESSAGE } },
];

export const PROMPT_HIT = '检索词';
export const PROMPT_NO_KB = '没有依据的虚构问题';
export const PROMPT_CITE = '检索词';
export const PROMPT_BREAK = '问到一半';

function pair(userId: string, asstId: string, prompt: string, asst: Partial<Message>): Message[] {
  return [
    message({ id: userId, role: 'user', content: prompt }),
    message({ id: asstId, role: 'assistant', content: ANSWER, ...asst }),
  ];
}

export function hitConversation(): Conversation {
  return conversation({
    id: IDS.convHit,
    title: '虚构命中会话',
    use_kb: true,
    space_scope: SCOPE_SPACE,
    updated_at: shanghaiIso(0, 12),
  });
}

export function noKbConversation(): Conversation {
  return conversation({
    id: IDS.convNoKb,
    title: '虚构无依据会话',
    use_kb: true,
    space_scope: SCOPE_SPACE,
    updated_at: shanghaiIso(0, 12),
  });
}

export function citeConversation(): Conversation {
  return conversation({
    id: IDS.convCite,
    title: '虚构引用降级会话',
    use_kb: true,
    space_scope: SCOPE_SPACE,
    updated_at: shanghaiIso(0, 12),
  });
}

export function breakConversation(): Conversation {
  return conversation({
    id: IDS.convBreak,
    title: '虚构中断会话',
    updated_at: shanghaiIso(0, 12),
  });
}

export function detailOf(conv: Conversation, messages: Message[]): ConvDetail {
  return { ...conv, messages };
}

export function beforeSend(conv: Conversation): ConvDetail {
  return detailOf(conv, []);
}

export function hitDetail(): ConvDetail {
  return detailOf(
    hitConversation(),
    pair(IDS.userHit, IDS.asstHit, PROMPT_HIT, {
      content: ANSWER,
      citations: [HIT_CITE],
      no_kb_hit: false,
      status: 'ok',
    }),
  );
}

export function noKbDetail(): ConvDetail {
  return detailOf(
    noKbConversation(),
    pair(IDS.userNoKb, IDS.asstNoKb, PROMPT_NO_KB, {
      content: ANSWER,
      citations: [],
      no_kb_hit: true,
      status: 'ok',
    }),
  );
}

export function citeDetail(): ConvDetail {
  return detailOf(
    citeConversation(),
    pair(IDS.userCite, IDS.asstCite, PROMPT_CITE, {
      content: ANSWER,
      citations: [],
      no_kb_hit: true,
      status: 'ok',
    }),
  );
}

export function breakDetail(): ConvDetail {
  return detailOf(breakConversation(), [
    message({ id: IDS.userBreak, role: 'user', content: PROMPT_BREAK }),
    message({
      id: IDS.asstBreak,
      role: 'assistant',
      content: DELTA_1,
      citations: [],
      no_kb_hit: false,
      status: 'interrupted',
    }),
  ]);
}

export function listOf(conv: Conversation): ConversationPage {
  return { items: [conv], next_cursor: null };
}

export function pinnedPair(newest: Conversation, older: Conversation): ConversationPage {
  return { items: [newest, older], next_cursor: null };
}

export function titledConversation(id: string, title: string, hour: number): Conversation {
  return conversation({ id, title, updated_at: shanghaiIso(0, hour) });
}

export function emptyList(): ConversationPage {
  return { items: [], next_cursor: null };
}

/** 第一页只有较新的一条，游标指向该页最后一条。第二页是空页。 */
export function pagedList(item: Conversation): {
  first: ConversationPage;
  rest: ConversationPage;
} {
  return {
    first: { items: [item], next_cursor: encodeCursor(item.updated_at, item.id) },
    rest: { items: [], next_cursor: null },
  };
}
