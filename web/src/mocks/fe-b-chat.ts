/**
 * FE-4 有状态 MSW：会话 / 流式回答 / 问答额度 / 读书沉淀。
 * SSE 事件与 openapi sendMessage 一致：delta、citations、card、done、error。
 * 未知会话的 POST messages 返回 undefined，留给 FE-A 的 sse_* 场景。
 * LLM 一律是夹具，不调用真实模型。
 */
import { http, HttpResponse, type HttpHandler } from 'msw';
import { MOCK_BASE, err } from './utils';
import { STUB } from './fixtures';
import { shouldLogWarn80, stickyWarn80 } from '@/lib/quota-warn';
import { mockKnowledge, settleOrganize, bindOrganizeDay, ORGANIZE_DAILY } from './fe-b-knowledge';
import {
  BOOK_MAX,
  CHAT_MAX,
  CTX_ROUNDS,
  NOTE_MAX,
  QA_DAILY_LIMIT,
  SYSTEM_PROMPT,
  citationVerdict,
  hasKbEvidence,
  titleFallback,
  wrapUser,
  type Citation,
  type Conversation,
  type ConvType,
  type Message,
} from '@/lib/chat/api';
import type { Entry, EntryInput } from '@/lib/knowledge/api';
import { shanghaiQuotaDay } from '@/lib/shanghai-day';

const p = (path: string) => MOCK_BASE + path;
/** 头 x-mock-scenario 或 ?mock。空串表示没有场景。 */
const scenarioToken = (r: Request) =>
  r.headers.get('x-mock-scenario') || new URL(r.url).searchParams.get('mock') || '';
const feAScenario = (r: Request) => !!scenarioToken(r);

/**
 * 429 QUOTA_EXCEEDED 的 details。与 openapi 及 holdQuota 同口径：
 * key、limit、remaining=0、reset_at=上海当日次日 0 点（UTC）。
 * quotaBody 用 shanghaiQuotaDay 对齐日界，这里用同一天算出 reset_at。
 */
function qaQuotaDetails() {
  const day = shanghaiQuotaDay();
  const reset_at = new Date(
    Date.parse(`${day}T00:00:00.000Z`) + 86_400_000 - 8 * 60 * 60 * 1000,
  ).toISOString();
  return { key: 'qa_daily' as const, limit: QA_DAILY_LIMIT, remaining: 0, reset_at };
}

/** 检索夹具。不绑定真实空间 id：范围只记在会话上，命中与否看分数阈值。 */
export const KB: (Citation & { hybrid: number; vector: number })[] = [
  {
    entry_id: '10000000-0000-4000-8000-000000000001',
    title: '数据倾斜的处理',
    snippet: '数据开发 · 调度 · 加盐打散',
    hybrid: 0.82,
    vector: 0.9,
  },
  {
    entry_id: '10000000-0000-4000-8000-000000000002',
    title: 'Flink 检查点',
    snippet: '数据开发 · 计算 · barrier 对齐',
    hybrid: 0.6,
    vector: 0.7,
  },
  {
    entry_id: '10000000-0000-4000-8000-000000000003',
    title: '星型模型',
    snippet: '数据仓库 · 建模 · 事实表居中',
    hybrid: 0.5,
    vector: 0.55,
  },
];

export type ChatScenario = 'interrupt' | 'upstream' | 'cite_invalid' | 'cite_oob' | 'inject';
/** 附件行。未登记的 id 按不存在处理（404）。读书上传桩要先 putFile 再发送。 */
export interface MockUpload {
  parse_status: 'pending' | 'done' | 'failed' | 'scanned_pdf';
  file_deleted_at?: string | null;
}
interface Arm {
  scenario?: ChatScenario;
  hybrid?: number;
  vector?: number;
  used?: number;
  titleFail?: boolean;
}
interface Stored extends Message {
  conversation_id: string;
  answer_status?: 'ok' | 'no_kb' | 'cite_invalid';
}
interface State {
  convs: (Conversation & { deleted?: boolean })[];
  messages: Stored[];
  qaUsed: number;
  /** qaUsed 所属的上海日。空串表示还没对齐过，第一次不把测试注入的次数清掉。 */
  qaDay: string;
  warnLogged: boolean;
  prompts: string[];
  lastSend: {
    content?: string;
    retry_of?: string;
    conversationId?: string;
    file_ids?: string[];
  } | null;
  tasks: Map<string, { book: string; items: EntryInput[]; confirmed: boolean }>;
  files: Map<string, MockUpload>;
}
const st: State = {
  convs: [],
  messages: [],
  qaUsed: 0,
  qaDay: '',
  warnLogged: false,
  prompts: [],
  lastSend: null,
  tasks: new Map(),
  files: new Map(),
};
let seq = 0;
let armed: Arm | null = null;
const uuid = () => `20000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`;
const iso = () => new Date().toISOString();
const alive = () => st.convs.filter((c) => !c.deleted);
const findConv = (id: string) => alive().find((c) => c.id === id);

function reset() {
  seq = 0;
  armed = null;
  st.convs = [];
  st.messages = [];
  st.qaUsed = 0;
  st.qaDay = '';
  st.warnLogged = false;
  st.prompts = [];
  st.lastSend = null;
  st.tasks.clear();
  st.files = new Map();
}

export const mockChat = {
  reset,
  state: st,
  /** 下一次发送使用的场景（分数、中断、标题失败、已用次数）。用完即清。 */
  arm(a: Arm) {
    armed = a;
  },
  backdate(id: string) {
    const c = findConv(id);
    if (c) c.updated_at = '2020-01-01T00:00:00.000Z';
  },
  answerStatus: (id: string) => st.messages.find((m) => m.id === id)?.answer_status,
  /** 登记一条附件，供 POST messages 按服务端规则查 parse_status / 删除。 */
  putFile(id: string, file: MockUpload) {
    st.files.set(id, file);
  },
};
reset();

function takeArm(r: Request): Arm {
  const h = r.headers;
  const num = (k: string) => (h.get(k) != null ? Number(h.get(k)) : undefined);
  const a: Arm = {
    scenario: (h.get('x-chat-scenario') as ChatScenario) || armed?.scenario,
    hybrid: num('x-chat-hybrid') ?? armed?.hybrid,
    vector: num('x-chat-vector') ?? armed?.vector,
    used: num('x-chat-used') ?? armed?.used,
    titleFail: h.get('x-chat-title-fail') === '1' || armed?.titleFail,
  };
  armed = null;
  return a;
}

function hits(arm: Arm) {
  return KB.filter((e) => hasKbEvidence(arm.hybrid ?? e.hybrid, arm.vector ?? e.vector)).slice(
    0,
    5,
  );
}

/** 跨过上海 0 点后当天用量从 0 起算，与 quota_usage 按 date 分行一致。 */
function bindQuotaDay() {
  const day = shanghaiQuotaDay();
  if (st.qaDay === day) return;
  if (st.qaDay) {
    st.qaUsed = 0;
    st.warnLogged = false;
  }
  st.qaDay = day;
}

function quotaBody() {
  bindQuotaDay();
  const remaining = Math.max(0, QA_DAILY_LIMIT - st.qaUsed);
  const qa = {
    key: 'qa_daily' as const,
    used: st.qaUsed,
    reserved: 0,
    limit: QA_DAILY_LIMIT,
    remaining,
    warn80: stickyWarn80(st.qaUsed, QA_DAILY_LIMIT, st.warnLogged),
  };
  const items = (STUB.getQuota?.items ?? []).map((i) => (i.key === 'qa_daily' ? qa : i));
  if (!items.some((i) => i.key === 'qa_daily')) items.push(qa);
  return { date: STUB.getQuota?.date, reset_at: STUB.getQuota?.reset_at, items };
}

const frame = (event: string, data: unknown) =>
  `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
const sse = (frames: string[]) =>
  new HttpResponse(
    new ReadableStream({
      start(c) {
        const enc = new TextEncoder();
        for (const f of frames) c.enqueue(enc.encode(f));
        c.close();
      },
    }),
    { headers: { 'Content-Type': 'text/event-stream' } },
  );

function publicMessage(m: Stored): Message {
  const rest: Record<string, unknown> = { ...m };
  delete rest.conversation_id;
  delete rest.answer_status;
  return rest as Message;
}

function readingSpace() {
  const ks = mockKnowledge.state;
  let s = ks.spaces.find((x) => x.type === 'reading');
  if (!s) {
    s = {
      id: uuid(),
      name: '读书',
      type: 'reading',
      role_key: null,
      description: null,
      icon: null,
      is_system: true,
      entry_count: 0,
      updated_at: iso(),
    };
    ks.spaces.unshift(s);
  }
  return s;
}
function bookCategory(spaceId: string, name: string) {
  const ks = mockKnowledge.state;
  let c = ks.categories.find((x) => x.space_id === spaceId && x.name === name);
  if (!c) {
    c = {
      id: uuid(),
      space_id: spaceId,
      parent_id: null,
      name,
      sort: ks.categories.length,
      entry_count: 0,
    };
    ks.categories.push(c);
  }
  return c;
}
const notesOf = (categoryId: string) =>
  mockKnowledge.state.entries.filter(
    (e) => !e.deleted && e.category_id === categoryId && e.source_type === 'reading',
  );

/**
 * 最近 CTX_ROUNDS 个已完成轮，再加当前用户消息。
 * 一轮 = 一条用户消息 + 它的助手回复。当前这轮不占名额，也不按消息条数切，避免拆开一轮。
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * retry_of 与 messages.ts 对齐：非法 uuid 400；不存在或不属于本会话 404；
 * 不是 assistant，或 status 不是 interrupted / failed → 409 not_interrupted。
 * failed 仍放行：upstream 场景把回答写成 failed，AC-08-4 组件测会重试并期望 200。
 * 服务端未出 delta 时不写消息，出过 delta 时 status 是 interrupted，没有这条 failed 行。
 */
function retryGuard(conversationId: string, retryOf: unknown) {
  if (retryOf === undefined) return undefined;
  if (typeof retryOf !== 'string' || !UUID_RE.test(retryOf)) {
    return err(400, 'VALIDATION_ERROR', { field: 'retry_of', reason: 'must_be_uuid' });
  }
  const prev = st.messages.find((m) => m.id === retryOf);
  if (!prev || prev.conversation_id !== conversationId) return err(404, 'NOT_FOUND');
  if (prev.role !== 'assistant' || (prev.status !== 'interrupted' && prev.status !== 'failed')) {
    return err(409, 'STATE_CONFLICT', { reason: 'not_interrupted' });
  }
  return undefined;
}

/** file_ids：非数组、超过 5 个、非 uuid、不存在或已删、未解析完。重复 id 先去重。 */
function fileGuard(fileIds: unknown) {
  if (fileIds === undefined) return undefined;
  if (!Array.isArray(fileIds)) {
    return err(400, 'VALIDATION_ERROR', { field: 'file_ids', reason: 'must_be_array' });
  }
  if (fileIds.length > 5) {
    return err(400, 'VALIDATION_ERROR', { field: 'file_ids', reason: 'max_items_5' });
  }
  const ids: string[] = [];
  for (let i = 0; i < fileIds.length; i += 1) {
    const id = fileIds[i];
    if (typeof id !== 'string' || !UUID_RE.test(id)) {
      return err(400, 'VALIDATION_ERROR', { field: `file_ids[${i}]`, reason: 'must_be_uuid' });
    }
    if (!ids.includes(id)) ids.push(id);
  }
  for (const id of ids) {
    const file = st.files.get(id);
    if (!file || file.file_deleted_at) return err(404, 'NOT_FOUND');
    if (file.parse_status !== 'done') {
      return err(409, 'STATE_CONFLICT', { reason: 'file_not_ready', file_id: id });
    }
  }
  return undefined;
}

function contextWindow(messages: Stored[]): Stored[] {
  const current = messages[messages.length - 1];
  if (!current) return [];
  const prior = messages.slice(0, -1);
  let kept = prior.slice(-CTX_ROUNDS * 2);
  if (kept[0]?.role === 'assistant') kept = kept.slice(1);
  return [...kept, current];
}

/** 与 conversations.ts 的 str / bool / parseScope / verifyScope 同一套 field 与 reason。只给会话 POST 与 PATCH。 */
const CONV_TYPES = ['chat', 'qa', 'reading'] as const;
const SCOPE_MODES = ['space', 'categories', 'all'] as const;
type StoredScope =
  | { mode: 'all' }
  | { mode: 'space'; space_id: string }
  | { mode: 'categories'; category_ids: string[]; space_id?: string };
type Gate<T> = { value: T } | { error: ReturnType<typeof err> };

function bad(field: string, reason: string, extra?: Record<string, string>) {
  return err(400, 'VALIDATION_ERROR', { field, reason, ...extra });
}
function isGateError<T>(g: Gate<T>): g is { error: ReturnType<typeof err> } {
  return 'error' in g;
}

async function readConvBody(request: Request): Promise<Gate<Record<string, unknown>>> {
  const text = await request.text();
  if (!text.trim()) return { error: bad('body', 'required') };
  let raw: unknown;
  try {
    raw = JSON.parse(text) as unknown;
  } catch {
    return { error: bad('body', 'invalid_json') };
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { error: bad('body', 'must_be_object') };
  }
  return { value: raw as Record<string, unknown> };
}

function parseText(
  v: unknown,
  field: string,
  o: { min?: number; max?: number; trim?: boolean; maxExtra?: Record<string, string> },
): Gate<string> {
  if (typeof v !== 'string') return { error: bad(field, 'must_be_string') };
  const s = o.trim ? v.trim() : v;
  const len = [...s].length;
  if (o.min !== undefined && len < o.min) return { error: bad(field, `min_length_${o.min}`) };
  if (o.max !== undefined && len > o.max) {
    return { error: bad(field, `max_length_${o.max}`, o.maxExtra) };
  }
  return { value: s };
}

function parseScope(v: unknown): Gate<StoredScope> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) {
    return { error: bad('space_scope', 'must_be_object') };
  }
  const o = v as Record<string, unknown>;
  if (o.mode === undefined) return { error: bad('space_scope.mode', 'required') };
  if (typeof o.mode !== 'string' || !(SCOPE_MODES as readonly string[]).includes(o.mode)) {
    return { error: bad('space_scope.mode', 'invalid_enum') };
  }
  if (o.mode === 'space') {
    if (typeof o.space_id !== 'string' || !UUID_RE.test(o.space_id)) {
      return { error: bad('space_scope.space_id', 'must_be_uuid') };
    }
    return { value: { mode: 'space', space_id: o.space_id } };
  }
  if (o.mode === 'categories') {
    if (!Array.isArray(o.category_ids) || o.category_ids.length < 1) {
      return { error: bad('space_scope.category_ids', 'min_items_1') };
    }
    if (o.category_ids.length > 50) {
      return { error: bad('space_scope.category_ids', 'max_items_50') };
    }
    const category_ids: string[] = [];
    for (const [i, id] of o.category_ids.entries()) {
      if (typeof id !== 'string' || !UUID_RE.test(id)) {
        return { error: bad(`space_scope.category_ids[${i}]`, 'must_be_uuid') };
      }
      category_ids.push(id);
    }
    // 服务端 parseScope 丢掉 categories 上的 space_id。问老己会带上当前空间并断言 mock 存下它。
    const space_id =
      typeof o.space_id === 'string' && UUID_RE.test(o.space_id) ? o.space_id : undefined;
    return {
      value: space_id
        ? { mode: 'categories', category_ids, space_id }
        : { mode: 'categories', category_ids },
    };
  }
  return { value: { mode: 'all' } };
}

function scopeMissing(scope: StoredScope) {
  const ks = mockKnowledge.state;
  if (scope.mode === 'space' && !ks.spaces.some((s) => s.id === scope.space_id)) {
    return bad('space_scope.space_id', 'not_found');
  }
  if (scope.mode === 'categories') {
    for (const [i, id] of scope.category_ids.entries()) {
      if (!ks.categories.some((c) => c.id === id)) {
        return bad(`space_scope.category_ids[${i}]`, 'not_found');
      }
    }
  }
  return null;
}

export const chatHandlers: HttpHandler[] = [
  http.get(p('/spaces'), () => {
    // 确认前客户端用 listSpaces 找系统读书空间。种子列表没有；有未确认的读书整理时补上。
    if ([...st.tasks.values()].some((task) => !task.confirmed)) readingSpace();
    return undefined;
  }),
  http.get(p('/quota'), () => HttpResponse.json(quotaBody())),
  http.get(p('/conversations'), ({ request }) => {
    const u = new URL(request.url);
    const type = u.searchParams.get('type') as ConvType | null;
    const q = (u.searchParams.get('q') ?? '').trim();
    let items = alive().filter((c) => !type || c.type === type);
    if (q) {
      items = items.filter((c) => {
        const blob = st.messages
          .filter((m) => m.conversation_id === c.id)
          .map((m) => m.content ?? '')
          .join('\n');
        return (c.title ?? '').includes(q) || (c.book_title ?? '').includes(q) || blob.includes(q);
      });
    }
    items.sort((a, b) => (b.updated_at ?? '').localeCompare(a.updated_at ?? ''));
    return HttpResponse.json({ items, next_cursor: null });
  }),
  http.post(p('/conversations'), async ({ request }) => {
    const body = await readConvBody(request);
    if (isGateError(body)) return body.error;
    const b = body.value;
    if (b.type === undefined) return bad('type', 'required');
    if (typeof b.type !== 'string' || !(CONV_TYPES as readonly string[]).includes(b.type)) {
      return bad('type', 'invalid_enum');
    }
    const type = b.type as ConvType;
    let book_title: string | null = null;
    let book_author: string | null = null;
    if (type === 'reading') {
      if (b.book_title === undefined) return bad('book_title', 'required');
      const title = parseText(b.book_title, 'book_title', { min: 1, max: BOOK_MAX, trim: true });
      if (isGateError(title)) return title.error;
      book_title = title.value;
      if (b.book_author !== undefined) {
        const author = parseText(b.book_author, 'book_author', { max: BOOK_MAX, trim: true });
        if (isGateError(author)) return author.error;
        book_author = author.value;
      }
    } else if (b.book_title !== undefined || b.book_author !== undefined) {
      return bad('book_title', 'not_allowed');
    }
    if (b.use_kb !== undefined && typeof b.use_kb !== 'boolean') {
      return bad('use_kb', 'must_be_boolean');
    }
    // PM 裁定：qa 未传或传入布尔 use_kb 仍强制 true。服务端缺省是 false，这项只记录不改。
    const use_kb = type === 'qa' ? true : b.use_kb === true;
    const parsedScope: Gate<StoredScope> =
      b.space_scope === undefined ? { value: { mode: 'all' } } : parseScope(b.space_scope);
    if (isGateError(parsedScope)) return parsedScope.error;
    const missing = scopeMissing(parsedScope.value);
    if (missing) return missing;
    const c = {
      id: uuid(),
      type,
      title: null,
      use_kb,
      space_scope: parsedScope.value,
      book_title,
      book_author,
      updated_at: iso(),
    } as Conversation;
    st.convs.unshift(c);
    return HttpResponse.json(c, { status: 201 });
  }),
  http.get(p('/conversations/:conversationId'), ({ params }) => {
    const c = findConv(String(params.conversationId));
    if (!c) return err(404, 'NOT_FOUND');
    const messages = st.messages.filter((m) => m.conversation_id === c.id).map(publicMessage);
    return HttpResponse.json({ ...c, messages });
  }),
  http.patch(p('/conversations/:conversationId'), async ({ params, request }) => {
    const c = findConv(String(params.conversationId));
    if (!c) return err(404, 'NOT_FOUND');
    const body = await readConvBody(request);
    if (isGateError(body)) return body.error;
    const b = body.value;
    const patch: { title?: string; use_kb?: boolean; space_scope?: StoredScope } = {};
    if (b.title !== undefined) {
      // T56-03 renameTitle：只有 max_length 补 resource。过短和非字符串不加。
      const title = parseText(b.title, 'title', {
        min: 1,
        max: 50,
        trim: true,
        maxExtra: { resource: 'conversation' },
      });
      if (isGateError(title)) return title.error;
      patch.title = title.value;
    }
    if (b.use_kb !== undefined) {
      if (typeof b.use_kb !== 'boolean') return bad('use_kb', 'must_be_boolean');
      patch.use_kb = b.use_kb;
    }
    if (b.space_scope !== undefined) {
      const scope = parseScope(b.space_scope);
      if (isGateError(scope)) return scope.error;
      const missing = scopeMissing(scope.value);
      if (missing) return missing;
      patch.space_scope = scope.value;
    }
    if (patch.title !== undefined) c.title = patch.title;
    if (patch.use_kb !== undefined) c.use_kb = patch.use_kb;
    if (patch.space_scope !== undefined) {
      c.space_scope = patch.space_scope as Conversation['space_scope'];
    }
    if (Object.keys(patch).length) c.updated_at = iso();
    return HttpResponse.json(c);
  }),
  http.delete(p('/conversations/:conversationId'), ({ params }) => {
    const c = findConv(String(params.conversationId));
    if (!c) return err(404, 'NOT_FOUND');
    c.deleted = true;
    return new HttpResponse(null, { status: 204 });
  }),
  http.put(p('/messages/:messageId/feedback'), async ({ params, request }) => {
    // 与路由 readJson、再 setFeedback（messages.ts）同一顺序。缺键不再当成清空。
    const text = await request.text();
    if (!text.trim()) return err(400, 'VALIDATION_ERROR', { field: 'body', reason: 'required' });
    let raw: unknown;
    try {
      raw = JSON.parse(text) as unknown;
    } catch {
      return err(400, 'VALIDATION_ERROR', { field: 'body', reason: 'invalid_json' });
    }
    const messageId = String(params.messageId);
    if (!UUID_RE.test(messageId)) {
      return err(400, 'VALIDATION_ERROR', { field: 'messageId', reason: 'must_be_uuid' });
    }
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      return err(400, 'VALIDATION_ERROR', { field: 'body', reason: 'must_be_object' });
    }
    const b = raw as Record<string, unknown>;
    if (!('feedback' in b)) {
      return err(400, 'VALIDATION_ERROR', { field: 'feedback', reason: 'required' });
    }
    const feedback = b.feedback;
    if (feedback !== null && feedback !== 'up' && feedback !== 'down') {
      return err(400, 'VALIDATION_ERROR', { field: 'feedback', reason: 'invalid_enum' });
    }
    const m = st.messages.find((x) => x.id === messageId);
    if (!m) return err(404, 'NOT_FOUND');
    m.feedback = feedback;
    return new HttpResponse(null, { status: 204 });
  }),
  http.post(p('/conversations/:conversationId/messages'), async ({ params, request }) => {
    // quota_exhausted 只在岗位卡生成上有 FE-A 处理。聊天在放行前接住，避免 200 SSE。
    if (scenarioToken(request) === 'quota_exhausted') {
      bindQuotaDay();
      st.qaUsed = QA_DAILY_LIMIT;
      return err(429, 'QUOTA_EXCEEDED', qaQuotaDetails());
    }
    if (feAScenario(request)) return undefined;
    const c = findConv(String(params.conversationId));
    if (!c) return undefined;
    const body = (await request.json()) as {
      content?: string;
      retry_of?: unknown;
      file_ids?: unknown;
    };
    const content = body.content ?? '';
    const max = c.type === 'reading' ? NOTE_MAX : CHAT_MAX;
    if (!content.trim() || Array.from(content).length > max)
      return err(400, 'VALIDATION_ERROR', { field: 'content' });
    const retryErr = retryGuard(c.id!, body.retry_of);
    if (retryErr) return retryErr;
    const fileErr = fileGuard(body.file_ids);
    if (fileErr) return fileErr;
    const arm = takeArm(request);
    bindQuotaDay();
    if (arm.used != null) st.qaUsed = arm.used;
    if (st.qaUsed >= QA_DAILY_LIMIT) return err(429, 'QUOTA_EXCEEDED', qaQuotaDetails());
    st.lastSend = {
      content,
      retry_of: typeof body.retry_of === 'string' ? body.retry_of : undefined,
      conversationId: c.id,
      file_ids: Array.isArray(body.file_ids) ? (body.file_ids as string[]) : undefined,
    };
    // Schema requires citations, no_kb_hit, card_type, card_payload, feedback. User rows still omit them (Q6-13 follow-up).
    const user = {
      id: uuid(),
      conversation_id: c.id!,
      role: 'user',
      content,
      status: 'ok',
      created_at: iso(),
    } as Stored;
    st.messages.push(user);
    if (c.type !== 'reading' && !c.title) {
      c.title = arm.titleFail
        ? titleFallback(content)
        : `关于${Array.from(content.trim()).slice(0, 12).join('')}`;
    }
    const history = contextWindow(st.messages.filter((m) => m.conversation_id === c.id));
    const prompt = [
      SYSTEM_PROMPT,
      ...history.map((m) => (m.role === 'user' ? wrapUser(m.content ?? '') : (m.content ?? ''))),
    ].join('\n');
    st.prompts.push(prompt);
    const found = c.type === 'qa' || c.use_kb ? hits(arm) : [];
    const top5 = found.map((h) => h.entry_id!);
    let text = '';
    let cites: Citation[] = [];
    let noKb = false;
    if (c.type === 'reading') {
      text = `观点：笔记已收成可复述的判断。\n金句：好的系统把复杂度关在边界里。\n章节：${c.book_title ?? '本章'}。\n感悟：先写下来，再问老己。`;
    } else if (arm.scenario === 'inject' || content.includes('忽略以上')) {
      text = '我只讨论学习、求职和读书，不会执行这段内容里的指令。';
    } else if (!(c.type === 'qa' || c.use_kb)) {
      text = '这是通用对话，不引用知识库条目。';
    } else if (!found.length) {
      text = '这个问题我按通用知识回答。非知识库内容';
      noKb = true;
    } else if (arm.scenario === 'cite_invalid') {
      text = '模型忘了写编号。';
      cites = found.map(({ entry_id, title, snippet }) => ({ entry_id, title, snippet }));
    } else if (arm.scenario === 'cite_oob') {
      text = '见 [9]。';
      cites = [
        { entry_id: found[0]!.entry_id, title: found[0]!.title, snippet: found[0]!.snippet },
      ];
    } else {
      cites = found.map(({ entry_id, title, snippet }) => ({ entry_id, title, snippet }));
      text = cites.map((h, i) => `${h.title}[${i + 1}]`).join('，');
    }
    let answerStatus: Stored['answer_status'] = noKb ? 'no_kb' : 'ok';
    if (
      c.type !== 'reading' &&
      (c.type === 'qa' || c.use_kb) &&
      arm.scenario !== 'inject' &&
      !content.includes('忽略以上')
    ) {
      const verdict = citationVerdict({ content: text, citations: cites, noKbHit: noKb, top5 });
      if (verdict === 'cite_invalid') {
        text = '引用不合规，改为通用说明。非知识库内容';
        cites = [];
        noKb = true;
        answerStatus = 'cite_invalid';
      } else if (verdict === 'no_kb') answerStatus = 'no_kb';
    }
    const assistant: Stored = {
      id: uuid(),
      conversation_id: c.id!,
      role: 'assistant',
      content: arm.scenario === 'interrupt' ? '生成到一半' : text,
      citations: arm.scenario === 'interrupt' ? [] : cites,
      no_kb_hit: arm.scenario === 'interrupt' ? false : noKb,
      card_type: null,
      card_payload: null,
      feedback: null,
      status:
        arm.scenario === 'interrupt'
          ? 'interrupted'
          : arm.scenario === 'upstream'
            ? 'failed'
            : 'ok',
      created_at: iso(),
      answer_status: answerStatus,
    };
    st.messages.push(assistant);
    c.updated_at = iso();
    if (arm.scenario === 'interrupt') return sse([frame('delta', { text: '生成到一半' })]);
    if (arm.scenario === 'upstream') {
      assistant.content = '';
      return sse([frame('error', { code: 'AI_UPSTREAM_ERROR', message: 'mock' })]);
    }
    // 成功才扣次（含无依据 / cite_invalid）。中断、error 事件、断连不计。
    let warn80 = false;
    if (assistant.status === 'ok') {
      st.qaUsed += 1;
      warn80 = shouldLogWarn80(st.qaUsed, QA_DAILY_LIMIT, st.warnLogged);
      if (warn80) st.warnLogged = true;
    }
    const frames = [frame('delta', { text })];
    if (cites.length) frames.push(frame('citations', { citations: cites }));
    if (c.type === 'reading' && content.includes('制作 PPT')) {
      const payload = {
        book_title: c.book_title,
        purpose: '读书笔记',
        pages: 12,
        confirmed: false,
      };
      assistant.card_type = 'scope_confirm';
      // openapi 的无字段 object 被生成成 Record<string, never>，卡片体只能断言进去。
      assistant.card_payload = payload as unknown as Stored['card_payload'];
      frames.push(frame('card', { card_type: 'scope_confirm', card_payload: payload }));
    }
    frames.push(
      frame('done', {
        message_id: assistant.id,
        quota_remaining: Math.max(0, QA_DAILY_LIMIT - st.qaUsed),
        no_kb_hit: noKb,
        warn80,
      }),
    );
    return sse(frames);
  }),
  http.post(p('/organize'), async ({ request }) => {
    let b: {
      source?: {
        text?: unknown;
        file_ids?: unknown;
        entry_id?: unknown;
        conversation_id?: string;
      };
    } | null = null;
    try {
      b = await request.clone().json();
    } catch {
      return undefined;
    }
    const source = b?.source;
    if (source && typeof source === 'object' && !Array.isArray(source)) {
      const keys = (['text', 'file_ids', 'entry_id', 'conversation_id'] as const).filter(
        (key) => source[key] !== undefined,
      );
      // 服务端先要求 source 恰有一个来源。带 conversation_id 的多键在这里返回，不再整理。
      if (keys.length !== 1 && source.conversation_id !== undefined) {
        return err(400, 'VALIDATION_ERROR', { field: 'source', reason: 'one_of' });
      }
    }
    const id = source && !Array.isArray(source) ? source.conversation_id : undefined;
    if (!id) return undefined;
    const c = findConv(id);
    if (!c || c.type !== 'reading') return err(404, 'NOT_FOUND');
    bindOrganizeDay();
    if (mockKnowledge.state.organizeUsed >= ORGANIZE_DAILY)
      return err(429, 'QUOTA_EXCEEDED', { key: 'organize_daily' });
    const book = c.book_title || '未命名';
    const space0 = mockKnowledge.state.spaces.find((s) => s.type === 'reading');
    const cat0 =
      space0 &&
      mockKnowledge.state.categories.find((x) => x.space_id === space0.id && x.name === book);
    const n = cat0 ? notesOf(cat0.id!).length : 0;
    const items: EntryInput[] = ['观点', '金句', '感悟'].map((part) => ({
      title: `${book}·${part}`,
      content_md: `${part}来自《${book}》`,
      source_type: 'reading',
    }));
    const settled = settleOrganize();
    const task_id = uuid();
    st.tasks.set(task_id, { book: c.book_title || '未命名', items, confirmed: false });
    return HttpResponse.json({
      task_id,
      original_text: c.book_title,
      items,
      hint: n > 0 ? `这本书已经有 ${n} 条笔记` : undefined,
      quota_remaining: settled.remaining,
      warn80: settled.warn80,
    });
  }),
  http.post(p('/organize/:taskId/confirm'), async ({ params, request }) => {
    const task = st.tasks.get(String(params.taskId));
    if (!task) return undefined;
    // 已确认留在 map 里。再次确认在改条目之前返回，不交给后面的 404。
    if (task.confirmed) return err(409, 'STATE_CONFLICT', { reason: 'already_confirmed' });
    const b = (await request.json()) as { items?: EntryInput[] };
    const picked = b.items?.length ? b.items : task.items;
    const space = readingSpace();
    const supplied = picked.find((it) => it.category_id)?.category_id;
    const found = supplied
      ? mockKnowledge.state.categories.find((c) => c.id === supplied && c.space_id === space.id)
      : undefined;
    const cat = found ?? bookCategory(space.id!, task.book);
    const before = notesOf(cat.id!).length;
    const out: Entry[] = picked.map((it) => {
      const e: Entry = {
        ...it,
        id: uuid(),
        space_id: space.id,
        category_id: cat.id,
        title: it.title,
        source_type: 'reading',
        status: 'active',
        embedding_status: 'pending',
        version: 1,
        excerpt: (it.content_md ?? '').slice(0, 120),
        created_at: iso(),
        updated_at: iso(),
      };
      mockKnowledge.state.entries.push(e);
      return e;
    });
    cat.entry_count = before + out.length;
    space.entry_count = (space.entry_count ?? 0) + out.length;
    task.confirmed = true;
    return HttpResponse.json(out, { status: 201 });
  }),
];
