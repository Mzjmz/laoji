/**
 * FE-3 有状态 MSW mock：空间 / 分类 / 条目（version 乐观锁、excerpt）/ 文件 / 整理（同步 + duplicates）/ 检索。
 * 只用于本线开发与测试；接入总入口需 FE-A 在 mocks/index.ts 前置合并 knowledgeHandlers 并 registerMockReset(mockKnowledge.reset)。
 * LLM 一律 mock：整理结果是按段落切分的假数据。
 * x-mock-scenario=embed_gate：语义检索只命中 embedding_status=done。
 * x-mock-scenario=embed_advance：GET /entries 把 pending 收成 done，不真等索引。
 * 没有这两个头时，检索口径与原来一样。
 */
import { http, HttpResponse, type HttpHandler } from 'msw';
import {
  CATEGORY_NAME_MAX,
  ENTRY_TITLE_MAX,
  KEY_POINT_MAX,
  SPACE_NAME_MAX,
  codePointLength,
} from '@/lib/code-point-length';
import { shouldLogWarn80 } from '@/lib/quota-warn';
import { shanghaiQuotaDay } from '@/lib/shanghai-day';
import { MOCK_BASE, err } from './handlers';
import { STUB } from './fixtures';
import { API_MOCKING } from '@/lib/env';
import type { Category, Entry, EntryInput, OrganizeResult, Space } from '@/lib/knowledge/api';
import { PREP_CATEGORY_ID, PREP_SPACE_ID } from '@/mocks/prep/ids';

const p = (path: string) => MOCK_BASE + path;
/** 带 FE-A 场景（?mock= / x-mock-scenario）或请求体不合本 mock 口径时返回 undefined，交给 FE-A 通用 handler */
const fallThrough = (r: Request) =>
  !!r.headers.get('x-mock-scenario') || new URL(r.url).searchParams.has('mock');
export const SPACE_MAX = 20;
export const CATEGORY_MAX = 50;
export const ORGANIZE_DAILY = 30;
/** GET /spaces 带这个请求头时，把列表补到 20 并含读书系统空间。种子列表不变。 */
export const KB_SCENARIO_SPACES_20 = 'spaces_20';

let seq = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`;
const iso = () => new Date().toISOString();
/** 与服务端口径一致：去 Markdown 后取前 120 字 */
export const toExcerpt = (md = '') =>
  md
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#>*_`~\-[\]()!|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);

/**
 * 整理读的上传行。POST /files 只在服务端也会留下 extracted_text 时写入。
 * entry/reading（缺省 entry）和 jd 写入解析文本。resume 不写入。测试仍可直接塞行。
 */
export interface MockOrganizeUpload {
  id: string;
  parse_status: string;
  extracted_text: string | null;
  file_deleted_at: string | null;
}
/** 只给知识库整理处理器用。读书会话仍先被 fe-b-chat 接走。 */
export interface MockOrganizeConversation {
  id: string;
  type: string;
  book_title: string | null;
  messages: string[];
}
export interface MockOrganizeTask {
  result: OrganizeResult;
  status: 'succeeded' | 'running' | 'failed';
  confirmed: boolean;
  type: 'organize' | 'split' | 'reading_to_entry';
  spaceId?: string;
  categoryId?: string;
  source?: Record<string, unknown>;
  allowSplit?: boolean;
  createdAt?: string;
  /** 失败时的文案 key。进行中和成功不写。 */
  error?: string;
}
interface State {
  spaces: Space[];
  categories: Category[];
  entries: (Entry & { deleted?: boolean })[];
  organizeUsed: number;
  /** organizeUsed 所属的上海日。空串表示还没对齐过，第一次不把测试注入的次数清掉。 */
  organizeDay: string;
  organizeWarnLogged: boolean;
  tasks: Map<string, MockOrganizeTask>;
  uploads: MockOrganizeUpload[];
  conversations: MockOrganizeConversation[];
  /** null = 不限制，与 entries_max 未配置相同。 */
  entriesMax: number | null;
  /** 整理正文码点上限。缺省 20000，与 max_input_chars 缺省相同。 */
  maxInputChars: number;
}
const st: State = {
  spaces: [],
  categories: [],
  entries: [],
  organizeUsed: 0,
  organizeDay: '',
  organizeWarnLogged: false,
  tasks: new Map(),
  uploads: [],
  conversations: [],
  entriesMax: null,
  maxInputChars: 20000,
};
/** 开发 mock 跨整页刷新共享的知识库。单测不打开 API_MOCKING，不写 localStorage。 */
const KB_KEY = 'laoji:mock:kb';
let mutePersist = false;

function persist() {
  if (mutePersist || !API_MOCKING || typeof localStorage === 'undefined') return;
  localStorage.setItem(
    KB_KEY,
    JSON.stringify({
      seq,
      spaces: st.spaces,
      categories: st.categories,
      entries: st.entries,
      organizeUsed: st.organizeUsed,
      organizeDay: st.organizeDay,
      organizeWarnLogged: st.organizeWarnLogged,
    }),
  );
}

function forgetPersisted() {
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(KB_KEY);
  } catch {
    // 隐私模式：当次内存状态仍可用
  }
}

function loadPersisted(): boolean {
  if (!API_MOCKING || typeof localStorage === 'undefined') return false;
  const raw = localStorage.getItem(KB_KEY);
  if (!raw) return false;
  try {
    const data = JSON.parse(raw) as {
      seq?: number;
      spaces?: Space[];
      categories?: Category[];
      entries?: State['entries'];
      organizeUsed?: number;
      organizeDay?: string;
      organizeWarnLogged?: boolean;
    };
    if (
      !Array.isArray(data.spaces) ||
      !Array.isArray(data.categories) ||
      !Array.isArray(data.entries)
    )
      return false;
    seq = data.seq ?? 0;
    st.spaces = data.spaces;
    st.categories = data.categories;
    st.entries = data.entries;
    st.organizeUsed = data.organizeUsed ?? 0;
    st.organizeDay = data.organizeDay ?? '';
    st.organizeWarnLogged = data.organizeWarnLogged === true;
    st.tasks = new Map();
    st.uploads = [];
    st.conversations = [];
    st.entriesMax = null;
    st.maxInputChars = 20000;
    return true;
  } catch {
    return false;
  }
}

const listItem = (e: Entry): Entry => {
  const rest = { ...e };
  delete rest.content_md;
  return rest;
};

function seed() {
  forgetPersisted();
  mutePersist = true;
  seq = 0;
  st.spaces = [];
  st.categories = [];
  st.entries = [];
  st.organizeUsed = 0;
  st.organizeDay = '';
  st.organizeWarnLogged = false;
  st.tasks.clear();
  st.uploads = [];
  st.conversations = [];
  st.entriesMax = null;
  st.maxInputChars = 20000;
  const sp: Space = {
    // 第一次 uuid() 固定是 ...0001，与备战清单预填的空间一致。
    id: uuid(),
    name: '数据开发',
    type: 'role',
    role_key: 'data_dev',
    description: null,
    icon: null,
    is_system: false,
    entry_count: 0,
    updated_at: iso(),
  };
  if (sp.id !== PREP_SPACE_ID) sp.id = PREP_SPACE_ID;
  st.spaces.push(sp);
  for (const [i, name] of ['数据建模', 'OLAP（ClickHouse）'].entries()) {
    const next = uuid();
    st.categories.push({
      // 仍调用 uuid()，种子条目 id 才停在 ...0004。展示用备战清单的分类 id。
      id: i === 0 ? PREP_CATEGORY_ID : next,
      space_id: sp.id,
      parent_id: null,
      name,
      sort: i,
      entry_count: 0,
    });
  }
  addEntry({
    space_id: sp.id,
    category_id: st.categories[0]!.id,
    title: '星型模型和雪花模型的区别',
    content_md: '## 星型模型\n维度表不再拆分，查询 join 少。\n\n## 雪花模型\n维度表规范化。',
    tags: ['建模'],
    difficulty: 'mid',
    status: 'active',
    source_type: 'manual',
  });
  mutePersist = false;
}

function addEntry(input: EntryInput): Entry {
  const e: Entry = {
    ...input,
    id: uuid(),
    status: input.status ?? 'draft',
    embedding_status: 'pending',
    version: 1,
    excerpt: toExcerpt(input.content_md),
    created_at: iso(),
    updated_at: iso(),
  };
  st.entries.push(e);
  recount();
  persist();
  return e;
}

function recount() {
  const alive = st.entries.filter((e) => !e.deleted);
  for (const s of st.spaces) s.entry_count = alive.filter((e) => e.space_id === s.id).length;
  for (const c of st.categories) c.entry_count = alive.filter((e) => e.category_id === c.id).length;
}

function hasReadingSpace() {
  return st.spaces.some((s) => s.is_system && s.type === 'reading');
}

/** 只在 x-kb-scenario=spaces_20 的 GET /spaces 上补齐。已是 20 且含读书时不动。 */
function ensureSpaces20() {
  if (st.spaces.length === SPACE_MAX && hasReadingSpace()) return;
  if (!hasReadingSpace()) {
    if (st.spaces.length >= SPACE_MAX) {
      const drop = st.spaces.findIndex((s) => !s.is_system && s.type !== 'reading');
      if (drop >= 0) st.spaces.splice(drop, 1);
    }
    st.spaces.push({
      id: uuid(),
      name: '读书',
      type: 'reading',
      role_key: null,
      description: null,
      icon: null,
      is_system: true,
      entry_count: 0,
      updated_at: iso(),
    });
  }
  let n = 1;
  while (st.spaces.length < SPACE_MAX && n <= SPACE_MAX + 5) {
    const name = `s${String(n).padStart(2, '0')}`;
    n += 1;
    if (st.spaces.some((s) => s.name === name)) continue;
    st.spaces.push({
      id: uuid(),
      name,
      type: 'custom',
      role_key: null,
      description: null,
      icon: null,
      is_system: false,
      entry_count: 0,
      updated_at: iso(),
    });
  }
  recount();
  persist();
}

const findEntry = (id: string) => st.entries.find((e) => e.id === id && !e.deleted);

/** 与服务端扫描件门槛一致：可见字（去掉空白）少于每页 20。 */
const SPARSE_PDF_CHARS = 20;

function pdfLiteralText(raw: string): string {
  const parts: string[] = [];
  for (const matched of raw.matchAll(/\((?:\\.|[^\\)])*\)/g)) {
    parts.push(
      matched[0].slice(1, -1).replace(/\\([nrtbf()\\])/g, (_full, ch: string) => {
        if (ch === 'n') return '\n';
        if (ch === 'r') return '\r';
        if (ch === 't') return '\t';
        return ch;
      }),
    );
  }
  return parts.join('');
}

/** md/txt 用正文。PDF 有页对象时只留括号里的字，否则整份文本。整理按这段查找。 */
async function extractedUploadText(
  ext: string,
  file: { text?: () => Promise<string>; arrayBuffer?: () => Promise<ArrayBuffer> },
): Promise<string> {
  const raw = await fileText(file);
  if (ext !== 'pdf' || !raw.startsWith('%PDF-')) return raw;
  return raw.match(/\/Type\s*\/Page(?!s)/g) ? pdfLiteralText(raw) : raw;
}

async function fileText(file: {
  text?: () => Promise<string>;
  arrayBuffer?: () => Promise<ArrayBuffer>;
}): Promise<string> {
  if (typeof file.text === 'function') {
    try {
      return await file.text();
    } catch {
      // 再试二进制
    }
  }
  if (typeof file.arrayBuffer !== 'function') return '';
  try {
    return new TextDecoder().decode(await file.arrayBuffer());
  } catch {
    return '';
  }
}

/** 原始前 5 字节，按 Latin-1。读不到时返回空串，调用方按不是 PDF 拒绝。 */
async function pdfMagic(file: {
  slice?: (start: number, end?: number) => { arrayBuffer: () => Promise<ArrayBuffer> };
  arrayBuffer?: () => Promise<ArrayBuffer>;
}): Promise<string> {
  try {
    const buf =
      typeof file.slice === 'function'
        ? await file.slice(0, 5).arrayBuffer()
        : typeof file.arrayBuffer === 'function'
          ? await file.arrayBuffer()
          : null;
    if (!buf) return '';
    return String.fromCharCode(...new Uint8Array(buf).subarray(0, 5));
  } catch {
    return '';
  }
}

/**
 * 以 %PDF- 开头才判断，与 pdf-parser / upload-pipeline 同一顺序。
 * 没有 /Type /Page：抽文本会抛错，对应 201 parse_fail_reason=corrupt。
 * 有页对象时只数括号里的正文；可见字少于每页 20 才是扫描件（422）。
 */
async function sparsePdf(file: {
  text?: () => Promise<string>;
  arrayBuffer?: () => Promise<ArrayBuffer>;
}): Promise<'sparse' | 'corrupt' | null> {
  const raw = await fileText(file);
  if (!raw.startsWith('%PDF-')) return null;
  const pages = raw.match(/\/Type\s*\/Page(?!s)/g);
  if (!pages || pages.length === 0) return 'corrupt';
  const visible = pdfLiteralText(raw).normalize('NFKC').replace(/\s+/g, '').length;
  return visible < SPARSE_PDF_CHARS * pages.length ? 'sparse' : null;
}

/**
 * 引导落库：与 auth onboarding 共用这一份空间/分类。
 * 种子「数据开发」是列表夹具，不是这个新用户的空间。先清掉，P04 只留下本次岗位和读书。
 */
function provisionRoles(roles: { key: string; name: string; categories: string[] }[]): Space[] {
  st.spaces = [];
  st.categories = [];
  st.entries = [];
  const created: Space[] = [];
  for (const r of roles) {
    const s: Space = {
      id: uuid(),
      name: r.name,
      type: 'role',
      role_key: r.key as Space['role_key'],
      description: null,
      icon: null,
      is_system: false,
      entry_count: 0,
      updated_at: iso(),
    };
    st.spaces.push(s);
    created.push(s);
    r.categories.forEach((name, i) => {
      st.categories.push({
        id: uuid(),
        space_id: s.id,
        parent_id: null,
        name,
        sort: i,
        entry_count: 0,
      });
    });
  }
  const reading: Space = {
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
  st.spaces.push(reading);
  created.push(reading);
  persist();
  return created;
}

/** 跨过上海 0 点后整理次数与 warn 日志从当天重新计。第一次不把测试注入的次数清掉。 */
export function bindOrganizeDay(now = new Date()) {
  const day = shanghaiQuotaDay(now);
  if (st.organizeDay === day) return;
  if (st.organizeDay) {
    st.organizeUsed = 0;
    st.organizeWarnLogged = false;
  }
  st.organizeDay = day;
}

/** 成功结算才记一次 warn80。失败路径不要调用。 */
export function settleOrganize(): { remaining: number; warn80: boolean } {
  bindOrganizeDay();
  st.organizeUsed += 1;
  const warn80 = shouldLogWarn80(st.organizeUsed, ORGANIZE_DAILY, st.organizeWarnLogged);
  if (warn80) st.organizeWarnLogged = true;
  return { remaining: Math.max(0, ORGANIZE_DAILY - st.organizeUsed), warn80 };
}

/**
 * 缺省剩余仍是 ORGANIZE_DAILY − organizeUsed（单测从 0 起算）。
 * 头 x-organize-quota-base=fixture 时，从 fixtures 的 organize_daily.remaining 往下减，
 * 与 GET /quota 的展示对齐，成功一次就少 1。
 */
function quotaRemaining(request: Request, settledRemaining: number): number {
  if (request.headers.get('x-organize-quota-base') !== 'fixture') return settledRemaining;
  const row = STUB.getQuota?.items?.find((item) => item.key === 'organize_daily');
  const base = typeof row?.remaining === 'number' ? row.remaining : settledRemaining;
  return Math.max(0, base - st.organizeUsed);
}

export const mockKnowledge = {
  reset: seed,
  state: st,
  provisionRoles,
  /** 模拟「别处改过」：服务端 version +1 */
  bumpVersion(id: string) {
    const e = findEntry(id);
    if (e) e.version = (e.version ?? 1) + 1;
  },
};
if (!loadPersisted()) seed();

/** 与 server/http/validate.ts 的 uuid 相同。 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** parseEntryInput：question 500、content_md 20000。标题用 ENTRY_TITLE_MAX。 */
const ENTRY_QUESTION_MAX = 500;
const ENTRY_CONTENT_MAX = 20000;

type FieldError = ReturnType<typeof err>;

function validationError(
  field: string,
  reason: string,
  extra?: Record<string, unknown>,
): FieldError {
  return err(400, 'VALIDATION_ERROR', extra ? { field, reason, ...extra } : { field, reason });
}

function readJsonObject(raw: unknown): { body: Record<string, unknown> } | { error: FieldError } {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
    return { error: validationError('body', 'must_be_object') };
  return { body: raw as Record<string, unknown> };
}

/** 与服务端 str(name, { min: 1, max, trim: true }) 的 field、reason 一致。 */
function readName(value: unknown, max: number): { name: string } | { error: FieldError } {
  if (typeof value !== 'string') return { error: validationError('name', 'must_be_string') };
  const name = value.trim();
  const len = codePointLength(name);
  if (len < 1) return { error: validationError('name', 'min_length_1') };
  if (len > max) return { error: validationError('name', `max_length_${max}`) };
  return { name };
}

/**
 * 与 parseEntryInput 的 title / question / content_md 一致。
 * 超长另带 resource=entry（规格；服务端 resource 由 T56-03 补）。
 */
function readEntryText(
  field: 'title' | 'question' | 'content_md',
  value: unknown,
  max: number,
  opts: { min?: number; trim?: boolean } = {},
): { text: string | undefined } | { error: FieldError } {
  if (value === undefined) return { text: undefined };
  if (typeof value !== 'string') return { error: validationError(field, 'must_be_string') };
  const text = opts.trim ? value.trim() : value;
  const len = codePointLength(text);
  if (opts.min !== undefined && len < opts.min)
    return { error: validationError(field, `min_length_${opts.min}`) };
  if (len > max)
    return { error: validationError(field, `max_length_${max}`, { resource: 'entry' }) };
  return { text };
}

const SOURCE_KEYS = ['text', 'file_ids', 'entry_id', 'conversation_id'] as const;
type SourceKey = (typeof SOURCE_KEYS)[number];
const DIFFICULTY_VALUES = new Set(['junior', 'mid', 'senior']);
const ORGANIZE_SOURCE_TYPES = new Set(['manual', 'paste', 'file', 'ai', 'reading']);

function normOrganize(s: string): string {
  return s.trim().replace(/\s+/g, ' ').toLowerCase();
}

function objectBody(
  raw: unknown,
  field: string,
): { body: Record<string, unknown> } | { error: FieldError } {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
    return { error: validationError(field, 'must_be_object') };
  return { body: raw as Record<string, unknown> };
}

function readUuid(value: unknown, field: string): { id: string } | { error: FieldError } {
  if (typeof value !== 'string' || !UUID_RE.test(value))
    return { error: validationError(field, 'must_be_uuid') };
  return { id: value };
}

function readStringList(
  field: string,
  value: unknown,
  maxItems: number,
  maxLen: number,
): { items: string[] } | { error: FieldError } {
  if (!Array.isArray(value)) return { error: validationError(field, 'must_be_array') };
  if (value.length > maxItems) return { error: validationError(field, `max_items_${maxItems}`) };
  const items: string[] = [];
  for (let i = 0; i < value.length; i++) {
    const item = value[i];
    const itemField = `${field}[${i}]`;
    if (typeof item !== 'string') return { error: validationError(itemField, 'must_be_string') };
    if (codePointLength(item) > maxLen)
      return { error: validationError(itemField, `max_length_${maxLen}`) };
    items.push(item);
  }
  return { items };
}

/** 有正文时仍只用 content_md，详情对比页的原文保持不变。没有正文才拼标题。 */
function entryOrganizeText(e: Entry): string {
  if (typeof e.content_md === 'string' && e.content_md) return e.content_md;
  return [e.title, e.question, e.content_md].filter((part): part is string => !!part).join('\n\n');
}

function resolveText(raw: unknown): { text: string } | { error: FieldError } {
  if (typeof raw !== 'string') return { error: validationError('source.text', 'must_be_string') };
  const len = codePointLength(raw);
  if (len < 1) return { error: validationError('source.text', 'min_length_1') };
  if (len > ENTRY_CONTENT_MAX) return { error: validationError('source.text', 'max_length_20000') };
  return { text: raw };
}

function resolveEntry(raw: unknown): { text: string } | { error: FieldError } {
  const id = readUuid(raw, 'source.entry_id');
  if ('error' in id) return id;
  const entry = findEntry(id.id);
  if (!entry) return { error: err(404, 'NOT_FOUND') };
  const text = entryOrganizeText(entry);
  if (!text) return { error: validationError('source.entry_id', 'empty') };
  return { text };
}

function resolveFileIds(raw: unknown): { text: string } | { error: FieldError } {
  if (!Array.isArray(raw)) return { error: validationError('source.file_ids', 'must_be_array') };
  if (raw.length < 1) return { error: validationError('source.file_ids', 'min_items_1') };
  if (raw.length > 5) return { error: validationError('source.file_ids', 'max_items_5') };
  const ids: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    const id = readUuid(raw[i], `source.file_ids[${i}]`);
    if ('error' in id) return id;
    ids.push(id.id);
  }
  const parts: string[] = [];
  for (const id of [...new Set(ids)]) {
    const file = st.uploads.find((row) => row.id === id);
    if (!file || file.file_deleted_at) return { error: err(404, 'NOT_FOUND') };
    if (file.parse_status !== 'done') {
      return { error: err(409, 'STATE_CONFLICT', { reason: 'file_not_ready', file_id: id }) };
    }
    parts.push(file.extracted_text ?? '');
  }
  const text = parts.join('\n\n').trim();
  if (!text) return { error: validationError('source.file_ids', 'empty') };
  return { text };
}

function resolveConversation(
  raw: unknown,
): { text: string; reading: { book_title: string | null } | null } | { error: FieldError } {
  const id = readUuid(raw, 'source.conversation_id');
  if ('error' in id) return id;
  const conv = st.conversations.find((row) => row.id === id.id);
  if (!conv) return { error: err(404, 'NOT_FOUND') };
  const text = conv.messages.filter(Boolean).join('\n\n');
  if (!text) return { error: validationError('source.conversation_id', 'empty') };
  return {
    text,
    reading: conv.type === 'reading' ? { book_title: conv.book_title } : null,
  };
}

function readingHint(bookTitle: string | null): string | undefined {
  if (!bookTitle) return undefined;
  const needle = normOrganize(bookTitle);
  if (!needle) return undefined;
  const n = st.entries.filter((e) => {
    if (e.deleted) return false;
    const blob = normOrganize(`${e.title ?? ''}\n${e.question ?? ''}\n${e.content_md ?? ''}`);
    return blob.includes(needle);
  }).length;
  return n > 0 ? `这本书已经有 ${n} 条笔记` : undefined;
}

async function readRequestJson(
  request: Request,
): Promise<{ raw: unknown } | { error: FieldError } | undefined> {
  if (fallThrough(request)) return undefined;
  const text = await request.text();
  if (!text.trim()) return { error: validationError('body', 'required') };
  try {
    return { raw: JSON.parse(text) as unknown };
  } catch {
    return { error: validationError('body', 'invalid_json') };
  }
}

function aliveEntryCount(): number {
  return st.entries.filter((e) => !e.deleted).length;
}

interface ConfirmDraft {
  space_id?: string;
  category_id?: string;
  title?: string;
  question?: string;
  key_points?: string[];
  content_md?: string;
  tags?: string[];
  difficulty?: 'junior' | 'mid' | 'senior' | null;
  status?: 'draft' | 'active';
}

function parseConfirmItem(
  raw: unknown,
  index: number,
): { draft: ConfirmDraft } | { error: FieldError } {
  const obj = objectBody(raw, `items[${index}]`);
  if ('error' in obj) return obj;
  const b = obj.body;
  const draft: ConfirmDraft = {};
  if (b.space_id !== undefined) {
    const id = readUuid(b.space_id, 'space_id');
    if ('error' in id) return id;
    draft.space_id = id.id;
  }
  if (b.category_id !== undefined) {
    const id = readUuid(b.category_id, 'category_id');
    if ('error' in id) return id;
    draft.category_id = id.id;
  }
  if (b.title !== undefined) {
    const title = readEntryText('title', b.title, ENTRY_TITLE_MAX, { min: 1, trim: true });
    if ('error' in title) return title;
    draft.title = title.text;
  }
  if (b.question !== undefined) {
    const question = readEntryText('question', b.question, ENTRY_QUESTION_MAX);
    if ('error' in question) return question;
    draft.question = question.text;
  }
  if (b.content_md !== undefined) {
    const content = readEntryText('content_md', b.content_md, ENTRY_CONTENT_MAX);
    if ('error' in content) return content;
    draft.content_md = content.text;
  }
  if (b.key_points !== undefined) {
    const list = readStringList('key_points', b.key_points, 10, KEY_POINT_MAX);
    if ('error' in list) return list;
    draft.key_points = list.items;
  }
  if (b.tags !== undefined) {
    const list = readStringList('tags', b.tags, 10, 10);
    if ('error' in list) return list;
    draft.tags = list.items;
  }
  if (b.difficulty !== undefined) {
    if (b.difficulty === null) draft.difficulty = null;
    else if (typeof b.difficulty === 'string' && DIFFICULTY_VALUES.has(b.difficulty))
      draft.difficulty = b.difficulty as ConfirmDraft['difficulty'];
    else return { error: validationError('difficulty', 'invalid_enum') };
  }
  if (
    b.source_type !== undefined &&
    (typeof b.source_type !== 'string' || !ORGANIZE_SOURCE_TYPES.has(b.source_type))
  ) {
    return { error: validationError('source_type', 'invalid_enum') };
  }
  if (b.status !== undefined) {
    if (b.status !== 'draft' && b.status !== 'active')
      return { error: validationError('status', 'invalid_enum') };
    draft.status = b.status;
  }
  return { draft };
}

function placeCategory(
  spaceId: string | undefined,
  categoryId: string,
): { space_id: string; category_id: string } | { error: FieldError } {
  const category = st.categories.find((row) => row.id === categoryId);
  if (!category?.id || !category.space_id)
    return { error: validationError('category_id', 'not_found') };
  if (spaceId !== undefined && category.space_id !== spaceId)
    return { error: validationError('category_id', 'not_in_space') };
  return { space_id: category.space_id, category_id: category.id };
}

function applyReplace(
  cur: Entry & { deleted?: boolean },
  draft: ConfirmDraft,
  place: { space_id: string; category_id: string } | null,
): Entry {
  cur.title = draft.title ?? cur.title;
  if (draft.question !== undefined) cur.question = draft.question;
  if (draft.key_points) cur.key_points = draft.key_points;
  if (draft.content_md !== undefined) cur.content_md = draft.content_md;
  if (draft.tags) cur.tags = draft.tags;
  if (draft.difficulty !== undefined) cur.difficulty = draft.difficulty;
  cur.status = draft.status ?? 'active';
  if (place) {
    cur.space_id = place.space_id;
    cur.category_id = place.category_id;
  }
  cur.version = (cur.version ?? 1) + 1;
  cur.embedding_status = 'pending';
  Object.assign(cur, { excerpt: toExcerpt(cur.content_md) });
  cur.updated_at = iso();
  return cur;
}

function readOrganizePlacement(
  body: Record<string, unknown>,
): { spaceId?: string; categoryId?: string } | { error: FieldError } {
  if (body.space_id === undefined && body.category_id === undefined) return {};
  let spaceId: string | undefined;
  let categoryId: string | undefined;
  if (body.space_id !== undefined) {
    const id = readUuid(body.space_id, 'space_id');
    if ('error' in id) return id;
    spaceId = id.id;
  }
  if (body.category_id !== undefined) {
    const id = readUuid(body.category_id, 'category_id');
    if ('error' in id) return id;
    categoryId = id.id;
  }
  if (categoryId) {
    const located = placeCategory(spaceId, categoryId);
    if ('error' in located) return located;
    return { spaceId: located.space_id, categoryId: located.category_id };
  }
  if (spaceId && !st.spaces.some((space) => space.id === spaceId)) {
    return { error: validationError('space_id', 'not_found') };
  }
  return { spaceId };
}

function organizeListItem(id: string, task: MockOrganizeTask) {
  return {
    task_id: id,
    original_text: task.result.original_text ?? '',
    items: task.result.items ?? [],
    duplicates: task.result.duplicates ?? [],
    ...(task.result.hint ? { hint: task.result.hint } : {}),
    ...(task.spaceId ? { space_id: task.spaceId } : {}),
    ...(task.categoryId ? { category_id: task.categoryId } : {}),
    source: task.source ?? { text: task.result.original_text ?? '' },
    allow_split: task.allowSplit !== false,
    created_at: task.createdAt ?? '1970-01-01T00:00:00.000Z',
    status: task.status,
    ...(task.error ? { error: task.error } : {}),
  };
}

/** 未确认的成功，外加最近一条未放弃的 running 或 failed。已确认的不出现。 */
function listUnconfirmedOrganize() {
  const rows = new Map<string, MockOrganizeTask>();
  for (const [id, task] of st.tasks) {
    if (task.status === 'succeeded' && !task.confirmed) rows.set(id, task);
  }
  const open = [...st.tasks.entries()]
    .filter(
      ([, task]) =>
        (task.status === 'running' || task.status === 'failed') && !task.confirmed,
    )
    .sort((a, b) => {
      const left = a[1].createdAt ?? '';
      const right = b[1].createdAt ?? '';
      if (left === right) return 0;
      return left < right ? 1 : -1;
    });
  const latest = open[0];
  if (latest) rows.set(latest[0], latest[1]);
  const items = [...rows.entries()]
    .map(([id, task]) => organizeListItem(id, task))
    .sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0));
  return HttpResponse.json({ items });
}

/** 额度检查之后才落失败任务。不调用 settleOrganize，所以不扣次。 */
function storeFailedOrganize(
  text: string,
  placed: { spaceId?: string; categoryId?: string },
  source: Record<string, unknown>,
  allow: boolean,
  reading: { book_title: string | null } | null,
  status: 502 | 504,
  code: 'AI_UPSTREAM_ERROR' | 'AI_TIMEOUT',
  errorKey: string,
) {
  const taskId = uuid();
  st.tasks.set(taskId, {
    result: { task_id: taskId, original_text: text, items: [], duplicates: [] },
    status: 'failed',
    confirmed: false,
    type: reading ? 'reading_to_entry' : 'organize',
    spaceId: placed.spaceId,
    categoryId: placed.categoryId,
    source,
    allowSplit: allow,
    createdAt: iso(),
    error: errorKey,
  });
  persist();
  return err(status, code, { task_id: taskId });
}

async function organizeCreate(request: Request) {
  const loaded = await readRequestJson(request);
  if (!loaded) return;
  if ('error' in loaded) return loaded.error;
  const parsed = objectBody(loaded.raw, 'body');
  if ('error' in parsed) return parsed.error;
  const b = parsed.body;
  if (b.source === undefined) return validationError('source', 'required');
  const src = objectBody(b.source, 'source');
  if ('error' in src) return src.error;
  const keys = SOURCE_KEYS.filter((key) => src.body[key] !== undefined);
  if (keys.length !== 1) return validationError('source', 'one_of');
  const key: SourceKey = keys[0]!;
  const allow =
    b.allow_split === undefined ? true : typeof b.allow_split === 'boolean' ? b.allow_split : null;
  if (allow === null) return validationError('allow_split', 'must_be_boolean');
  const placed = readOrganizePlacement(b);
  if ('error' in placed) return placed.error;
  let text: string;
  let reading: { book_title: string | null } | null = null;
  if (key === 'text') {
    const resolved = resolveText(src.body.text);
    if ('error' in resolved) return resolved.error;
    text = resolved.text;
  } else if (key === 'entry_id') {
    const resolved = resolveEntry(src.body.entry_id);
    if ('error' in resolved) return resolved.error;
    text = resolved.text;
  } else if (key === 'conversation_id') {
    const resolved = resolveConversation(src.body.conversation_id);
    if ('error' in resolved) return resolved.error;
    text = resolved.text;
    reading = resolved.reading;
  } else {
    const resolved = resolveFileIds(src.body.file_ids);
    if ('error' in resolved) return resolved.error;
    text = resolved.text;
  }
  if (codePointLength(text) > st.maxInputChars) {
    return err(413, 'PAYLOAD_TOO_LARGE', { field: 'source', limit: st.maxInputChars });
  }
  bindOrganizeDay();
  if (st.organizeUsed >= ORGANIZE_DAILY)
    return err(429, 'QUOTA_EXCEEDED', { key: 'organize_daily' });
  if (text.includes('[mock:timeout]')) {
    return storeFailedOrganize(
      text,
      placed,
      src.body,
      allow,
      reading,
      504,
      'AI_TIMEOUT',
      'organize.timeout',
    );
  }
  if (text.includes('[mock:build_failed]')) {
    return storeFailedOrganize(
      text,
      placed,
      src.body,
      allow,
      reading,
      502,
      'AI_UPSTREAM_ERROR',
      'ai.failed',
    );
  }
  const parts = (allow ? text.split(/\n{2,}/) : [text])
    .map((part) => part.trim())
    .filter(Boolean)
    .slice(0, 20);
  const itemSource: NonNullable<EntryInput['source_type']> =
    key === 'text'
      ? 'paste'
      : key === 'entry_id'
        ? 'ai'
        : key === 'conversation_id'
          ? reading
            ? 'reading'
            : 'paste'
          : 'file';
  const items: EntryInput[] = parts.map((part, i) => ({
    title:
      part
        .split('\n')[0]!
        .replace(/^#+\s*/, '')
        .slice(0, 30) || `要点 ${i + 1}`,
    content_md: part,
    key_points: [part.slice(0, 20)],
    tags: [],
    difficulty: null,
    source_type: itemSource,
  }));
  const titles = st.entries.filter((e) => !e.deleted);
  const duplicates = items.flatMap((it, i) =>
    titles
      .filter(
        (e) => e.title && it.title && (e.title.includes(it.title) || it.title.includes(e.title)),
      )
      .map((e) => ({ item_index: i, entry_id: e.id, title: e.title })),
  );
  const settled = settleOrganize();
  const hint = reading ? readingHint(reading.book_title) : undefined;
  const r: OrganizeResult = {
    task_id: uuid(),
    original_text: text,
    items,
    duplicates,
    ...(hint ? { hint } : {}),
    quota_remaining: quotaRemaining(request, settled.remaining),
    warn80: settled.warn80,
  };
  st.tasks.set(r.task_id!, {
    result: r,
    status: 'succeeded',
    confirmed: false,
    type: reading ? 'reading_to_entry' : items.length > 1 ? 'split' : 'organize',
    spaceId: placed.spaceId,
    categoryId: placed.categoryId,
    source: src.body,
    allowSplit: allow,
    createdAt: iso(),
  });
  persist();
  return HttpResponse.json(r);
}

async function organizeConfirm(taskId: string, request: Request) {
  const loaded = await readRequestJson(request);
  if (!loaded) return;
  if ('error' in loaded) return loaded.error;
  if (!UUID_RE.test(taskId)) return validationError('taskId', 'must_be_uuid');
  const task = st.tasks.get(taskId);
  if (!task) return err(404, 'NOT_FOUND');
  const parsed = objectBody(loaded.raw, 'body');
  if ('error' in parsed) return parsed.error;
  const b = parsed.body;
  if (b.abandon === true) {
    if (task.status !== 'failed') return err(409, 'STATE_CONFLICT', { reason: 'task_not_ready' });
    if (task.confirmed) return err(409, 'STATE_CONFLICT', { reason: 'already_confirmed' });
    task.confirmed = true;
    persist();
    return HttpResponse.json([], { status: 201 });
  }
  if (task.status !== 'succeeded') return err(409, 'STATE_CONFLICT', { reason: 'task_not_ready' });
  if (task.confirmed) return err(409, 'STATE_CONFLICT', { reason: 'already_confirmed' });
  if (!Array.isArray(b.items)) return validationError('items', 'must_be_array');
  if (b.items.length < 1) return validationError('items', 'min_items_1');
  if (b.items.length > 20) return validationError('items', 'max_items_20');
  let replaceId: string | undefined;
  if (b.replace_entry_id !== undefined) {
    const id = readUuid(b.replace_entry_id, 'replace_entry_id');
    if ('error' in id) return id.error;
    replaceId = id.id;
  }
  const drafts: ConfirmDraft[] = [];
  for (let i = 0; i < b.items.length; i++) {
    const item = parseConfirmItem(b.items[i], i);
    if ('error' in item) return item.error;
    if (!item.draft.title) return validationError(`items[${i}].title`, 'required');
    drafts.push(item.draft);
  }
  if (replaceId && !findEntry(replaceId)) return err(404, 'NOT_FOUND');
  for (let i = 0; i < drafts.length; i++) {
    const draft = drafts[i]!;
    if (replaceId && i === 0 && draft.category_id === undefined) continue;
    if (!draft.category_id) return validationError(`items[${i}].category_id`, 'required');
  }
  const adding = replaceId ? Math.max(0, drafts.length - 1) : drafts.length;
  if (st.entriesMax !== null && aliveEntryCount() + adding > st.entriesMax) {
    return err(409, 'LIMIT_EXCEEDED', { resource: 'entry', limit: st.entriesMax });
  }
  const sourceType = task.type === 'reading_to_entry' ? 'reading' : 'ai';
  const out: Entry[] = [];
  for (let i = 0; i < drafts.length; i++) {
    const draft = drafts[i]!;
    const omitCategory = !!(replaceId && i === 0 && draft.category_id === undefined);
    let place: { space_id: string; category_id: string } | null = null;
    if (!omitCategory) {
      const located = placeCategory(draft.space_id, draft.category_id!);
      if ('error' in located) return located.error;
      place = located;
    }
    if (replaceId && i === 0) {
      out.push(applyReplace(findEntry(replaceId)!, draft, place));
      continue;
    }
    const located = place ?? { space_id: draft.space_id!, category_id: draft.category_id! };
    out.push(
      addEntry({
        space_id: located.space_id,
        category_id: located.category_id,
        title: draft.title!,
        question: draft.question,
        key_points: draft.key_points ?? [],
        content_md: draft.content_md,
        tags: draft.tags ?? [],
        difficulty: draft.difficulty ?? null,
        source_type: sourceType,
        source_ref_id: taskId,
        status: draft.status ?? 'active',
      }),
    );
  }
  recount();
  task.confirmed = true;
  persist();
  return HttpResponse.json(out, { status: 201 });
}

/** 与 server/kb/services/search.ts 的 parseSearch 同一顺序、同一 field/reason。 */
const SEARCH_MODES = ['hybrid', 'keyword', 'semantic'] as const;
const SEARCH_SORTS = ['relevance', 'updated'] as const;
const SEARCH_DIFFICULTIES = ['junior', 'mid', 'senior'] as const;
const SEARCH_QUERY_MAX = 200;
const SEARCH_ID_MAX = 50;
const SEARCH_TAG_ITEMS = 20;
const SEARCH_TAG_LEN = 32;

type SearchMode = (typeof SEARCH_MODES)[number];
type SearchSort = (typeof SEARCH_SORTS)[number];
type SearchDifficulty = (typeof SEARCH_DIFFICULTIES)[number];
type SearchSpec = {
  query: string;
  mode: SearchMode;
  sort: SearchSort;
  offset: number;
  limit: number;
  space_ids?: string[];
  category_ids?: string[];
  tags?: string[];
  difficulty?: SearchDifficulty;
};

function readBoundedString(
  value: unknown,
  field: string,
  opts: { min?: number; max?: number; trim?: boolean },
): { text: string } | { error: FieldError } {
  if (typeof value !== 'string') return { error: validationError(field, 'must_be_string') };
  const text = opts.trim ? value.trim() : value;
  const len = codePointLength(text);
  if (opts.min !== undefined && len < opts.min)
    return { error: validationError(field, `min_length_${opts.min}`) };
  if (opts.max !== undefined && len > opts.max)
    return { error: validationError(field, `max_length_${opts.max}`) };
  return { text };
}

function readEnumValue<T extends string>(
  value: unknown,
  field: string,
  allowed: readonly T[],
): { text: T } | { error: FieldError } {
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value))
    return { error: validationError(field, 'invalid_enum') };
  return { text: value as T };
}

/** 与 server/http/validate.ts 的 int() 相同：非空数字字符串先转成数字。 */
function readBoundedInt(
  value: unknown,
  field: string,
  opts: { min?: number; max?: number },
): { n: number } | { error: FieldError } {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isInteger(n))
    return { error: validationError(field, 'must_be_integer') };
  if (opts.min !== undefined && n < opts.min)
    return { error: validationError(field, `min_${opts.min}`) };
  if (opts.max !== undefined && n > opts.max)
    return { error: validationError(field, `max_${opts.max}`) };
  return { n };
}

function readUuidList(value: unknown, field: string): { ids: string[] } | { error: FieldError } {
  if (!Array.isArray(value)) return { error: validationError(field, 'must_be_array') };
  if (value.length > SEARCH_ID_MAX) return { error: validationError(field, 'max_items_50') };
  const ids: string[] = [];
  for (let i = 0; i < value.length; i += 1) {
    const id = value[i];
    if (typeof id !== 'string' || !UUID_RE.test(id))
      return { error: validationError(`${field}[${i}]`, 'must_be_uuid') };
    ids.push(id);
  }
  return { ids };
}

function readSearchTags(value: unknown): { tags: string[] } | { error: FieldError } {
  if (!Array.isArray(value)) return { error: validationError('tags', 'must_be_array') };
  if (value.length > SEARCH_TAG_ITEMS) return { error: validationError('tags', 'max_items_20') };
  const tags: string[] = [];
  for (let i = 0; i < value.length; i += 1) {
    const item = readBoundedString(value[i], `tags[${i}]`, { max: SEARCH_TAG_LEN });
    if ('error' in item) return item;
    tags.push(item.text);
  }
  return { tags };
}

function parseSearchBody(raw: unknown): { spec: SearchSpec } | { error: FieldError } {
  const parsed = readJsonObject(raw);
  if ('error' in parsed) return parsed;
  const b = parsed.body;
  if (b.query === undefined) return { error: validationError('query', 'required') };
  const query = readBoundedString(b.query, 'query', {
    min: 1,
    max: SEARCH_QUERY_MAX,
    trim: true,
  });
  if ('error' in query) return query;
  const mode =
    b.mode === undefined
      ? { text: 'hybrid' as const }
      : readEnumValue(b.mode, 'mode', SEARCH_MODES);
  if ('error' in mode) return mode;
  const sort =
    b.sort === undefined
      ? { text: 'relevance' as const }
      : readEnumValue(b.sort, 'sort', SEARCH_SORTS);
  if ('error' in sort) return sort;
  const offset = b.offset === undefined ? { n: 0 } : readBoundedInt(b.offset, 'offset', { min: 0 });
  if ('error' in offset) return offset;
  const limit =
    b.limit === undefined ? { n: 20 } : readBoundedInt(b.limit, 'limit', { min: 1, max: 20 });
  if ('error' in limit) return limit;
  let space_ids: string[] | undefined;
  if (b.space_ids !== undefined) {
    const ids = readUuidList(b.space_ids, 'space_ids');
    if ('error' in ids) return ids;
    space_ids = ids.ids;
  }
  let category_ids: string[] | undefined;
  if (b.category_ids !== undefined) {
    const ids = readUuidList(b.category_ids, 'category_ids');
    if ('error' in ids) return ids;
    category_ids = ids.ids;
  }
  let tags: string[] | undefined;
  if (b.tags !== undefined) {
    const list = readSearchTags(b.tags);
    if ('error' in list) return list;
    tags = list.tags;
  }
  let difficulty: SearchDifficulty | undefined;
  if (b.difficulty !== undefined) {
    const value = readEnumValue(b.difficulty, 'difficulty', SEARCH_DIFFICULTIES);
    if ('error' in value) return value;
    difficulty = value.text;
  }
  return {
    spec: {
      query: query.text,
      mode: mode.text,
      sort: sort.text,
      offset: offset.n,
      limit: limit.n,
      space_ids,
      category_ids,
      tags,
      difficulty,
    },
  };
}

export const knowledgeHandlers: HttpHandler[] = [
  // ---- spaces ----
  http.get(p('/spaces'), ({ request }) => {
    if (request.headers.get('x-kb-scenario') === KB_SCENARIO_SPACES_20) ensureSpaces20();
    return HttpResponse.json(st.spaces);
  }),
  http.post(p('/spaces'), async ({ request }) => {
    const b = (await request.json()) as {
      name?: string;
      type?: 'role' | 'custom';
      description?: string;
    };
    const name = (b.name ?? '').trim();
    if (!name || name.length > 20) return err(400, 'VALIDATION_ERROR', { field: 'name' });
    if (st.spaces.length >= SPACE_MAX)
      return err(409, 'LIMIT_EXCEEDED', { resource: 'space', limit: SPACE_MAX });
    if (st.spaces.some((s) => s.name === name)) return err(409, 'CONFLICT_NAME_EXISTS');
    const s: Space = {
      id: uuid(),
      name,
      type: b.type ?? 'custom',
      role_key: null,
      description: b.description ?? null,
      icon: null,
      is_system: false,
      entry_count: 0,
      updated_at: iso(),
    };
    st.spaces.push(s);
    persist();
    return HttpResponse.json(s, { status: 201 });
  }),
  http.patch(p('/spaces/:spaceId'), async ({ params, request }) => {
    const s = st.spaces.find((x) => x.id === params.spaceId);
    if (!s) return err(404, 'NOT_FOUND');
    const parsed = readJsonObject(await request.json());
    if ('error' in parsed) return parsed.error;
    const named = readName(parsed.body.name, SPACE_NAME_MAX);
    if ('error' in named) return named.error;
    const { name } = named;
    if (st.spaces.some((x) => x.name === name && x.id !== s.id))
      return err(409, 'CONFLICT_NAME_EXISTS');
    Object.assign(s, { name, updated_at: iso() });
    persist();
    return HttpResponse.json(s);
  }),
  http.delete(p('/spaces/:spaceId'), async ({ params, request }) => {
    const s = st.spaces.find((x) => x.id === params.spaceId);
    if (!s) return err(404, 'NOT_FOUND');
    if (s.is_system) return err(403, 'FORBIDDEN');
    const b = (await request.json()) as { confirm_name?: string };
    if (b.confirm_name !== s.name) return err(400, 'VALIDATION_ERROR', { field: 'confirm_name' });
    st.spaces = st.spaces.filter((x) => x !== s);
    st.entries.forEach((e) => e.space_id === s.id && (e.deleted = true));
    recount();
    persist();
    return new HttpResponse(null, { status: 204 });
  }),
  // ---- categories ----
  http.get(p('/spaces/:spaceId/categories'), ({ params }) =>
    HttpResponse.json(
      st.categories.filter((c) => c.space_id === params.spaceId).sort((a, b) => a.sort! - b.sort!),
    ),
  ),
  http.post(p('/spaces/:spaceId/categories'), async ({ params, request }) => {
    const parsed = readJsonObject(await request.json());
    if ('error' in parsed) return parsed.error;
    const named = readName(parsed.body.name, CATEGORY_NAME_MAX);
    if ('error' in named) return named.error;
    const { name } = named;
    const mine = st.categories.filter((c) => c.space_id === params.spaceId);
    if (mine.length >= CATEGORY_MAX)
      return err(409, 'LIMIT_EXCEEDED', { resource: 'category', limit: CATEGORY_MAX });
    if (mine.some((c) => c.name === name)) return err(409, 'CONFLICT_NAME_EXISTS');
    const c: Category = {
      id: uuid(),
      space_id: params.spaceId as string,
      parent_id: null,
      name,
      sort: mine.length,
      entry_count: 0,
    };
    st.categories.push(c);
    persist();
    return HttpResponse.json(c, { status: 201 });
  }),
  http.put(p('/spaces/:spaceId/categories/order'), async ({ params, request }) => {
    if (fallThrough(request)) return;
    const spaceId = params.spaceId;
    if (typeof spaceId !== 'string' || !st.spaces.some((s) => s.id === spaceId))
      return err(404, 'NOT_FOUND');
    let raw: unknown;
    try {
      raw = await request.json();
    } catch {
      return validationError('body', 'must_be_object');
    }
    const parsed = readJsonObject(raw);
    if ('error' in parsed) return parsed.error;
    const ids = parsed.body.category_ids;
    if (!Array.isArray(ids)) return validationError('category_ids', 'must_be_array');
    for (let i = 0; i < ids.length; i += 1) {
      const id = ids[i];
      if (typeof id !== 'string' || !UUID_RE.test(id))
        return validationError(`category_ids[${i}]`, 'must_be_uuid');
    }
    const categoryIds = ids as string[];
    const mine = st.categories.filter((c) => c.space_id === spaceId);
    const set = new Set(categoryIds);
    if (
      set.size !== categoryIds.length ||
      set.size !== mine.length ||
      !mine.every((c) => c.id !== undefined && set.has(c.id))
    )
      return validationError('category_ids', 'must_match_space_categories');
    categoryIds.forEach((id, i) => {
      const c = mine.find((x) => x.id === id);
      if (c) c.sort = i;
    });
    persist();
    return new HttpResponse(null, { status: 204 });
  }),
  http.patch(p('/categories/:categoryId'), async ({ params, request }) => {
    const c = st.categories.find((x) => x.id === params.categoryId);
    if (!c) return err(404, 'NOT_FOUND');
    const parsed = readJsonObject(await request.json());
    if ('error' in parsed) return parsed.error;
    const named = readName(parsed.body.name, CATEGORY_NAME_MAX);
    if ('error' in named) return named.error;
    const { name } = named;
    if (st.categories.some((x) => x.space_id === c.space_id && x.name === name && x.id !== c.id))
      return err(409, 'CONFLICT_NAME_EXISTS');
    c.name = name;
    persist();
    return HttpResponse.json(c);
  }),
  http.delete(p('/categories/:categoryId'), async ({ params, request }) => {
    const c = st.categories.find((x) => x.id === params.categoryId);
    if (!c) return err(404, 'NOT_FOUND');
    const text = await request.text();
    const b = (text ? JSON.parse(text) : {}) as { mode?: string; target_category_id?: string };
    const inside = st.entries.filter((e) => e.category_id === c.id && !e.deleted);
    if (inside.length && !b.mode)
      return err(409, 'STATE_CONFLICT', { reason: 'mode_required', entry_count: inside.length });
    if (b.mode === 'move') {
      if (!b.target_category_id)
        return err(400, 'VALIDATION_ERROR', { field: 'target_category_id' });
      if (b.target_category_id === c.id)
        return validationError('target_category_id', 'same_as_source');
      inside.forEach((e) => (e.category_id = b.target_category_id));
    } else inside.forEach((e) => (e.deleted = true));
    st.categories = st.categories.filter((x) => x !== c);
    recount();
    persist();
    return new HttpResponse(null, { status: 204 });
  }),
  // ---- entries ----
  http.get(p('/entries'), ({ request }) => {
    // e2e 用这一下把「1 分钟后向量完成」提前。只改 pending，不改 version。
    if (request.headers.get('x-mock-scenario') === 'embed_advance') {
      for (const e of st.entries) {
        if (!e.deleted && e.embedding_status === 'pending') e.embedding_status = 'done';
      }
      persist();
    }
    const q = new URL(request.url).searchParams;
    let items = st.entries.filter((e) => !e.deleted);
    const eq = (k: 'space_id' | 'category_id' | 'difficulty' | 'status') => {
      const v = q.get(k);
      if (v) items = items.filter((e) => e[k] === v);
    };
    (['space_id', 'category_id', 'difficulty', 'status'] as const).forEach(eq);
    const tag = q.get('tag');
    if (tag) items = items.filter((e) => e.tags?.includes(tag));
    const sort = q.get('sort') ?? 'updated_desc';
    items = [...items].sort((a, b) =>
      sort === 'title_asc'
        ? (a.title ?? '').localeCompare(b.title ?? '')
        : (sort === 'created_desc' ? b.created_at! : b.updated_at!).localeCompare(
            sort === 'created_desc' ? a.created_at! : a.updated_at!,
          ),
    );
    const limit = Number(q.get('limit') ?? 20);
    const start = Number(q.get('cursor') ?? 0);
    const page = items.slice(start, start + limit);
    const next = start + limit < items.length ? String(start + limit) : null;
    return HttpResponse.json({ items: page.map(listItem), next_cursor: next });
  }),
  http.post(p('/entries'), async ({ request }) => {
    const parsed = readJsonObject(await request.json());
    if ('error' in parsed) return parsed.error;
    const b = parsed.body;
    if (b.title === undefined) return validationError('title', 'required');
    const title = readEntryText('title', b.title, ENTRY_TITLE_MAX, { min: 1, trim: true });
    if ('error' in title) return title.error;
    if (title.text === undefined) return validationError('title', 'required');
    const question = readEntryText('question', b.question, ENTRY_QUESTION_MAX);
    if ('error' in question) return question.error;
    const content = readEntryText('content_md', b.content_md, ENTRY_CONTENT_MAX);
    if ('error' in content) return content.error;
    const spaceId = b.space_id;
    if (typeof spaceId !== 'string' || !st.spaces.some((s) => s.id === spaceId))
      return err(400, 'VALIDATION_ERROR', { field: 'space_id' });
    const input: EntryInput = { ...(b as EntryInput), title: title.text, space_id: spaceId };
    if (question.text !== undefined) input.question = question.text;
    if (content.text !== undefined) input.content_md = content.text;
    return HttpResponse.json(addEntry(input), { status: 201 });
  }),
  http.get(p('/entries/:entryId'), ({ params }) => {
    const e = findEntry(params.entryId as string);
    return e ? HttpResponse.json(e) : err(404, 'NOT_FOUND');
  }),
  http.patch(p('/entries/:entryId'), async ({ params, request }) => {
    const e = findEntry(params.entryId as string);
    if (!e) return err(404, 'NOT_FOUND');
    const parsed = readJsonObject(await request.json());
    if ('error' in parsed) return parsed.error;
    const { version, ...rest } = parsed.body;
    const patch = { ...rest } as EntryInput;
    const title = readEntryText('title', patch.title, ENTRY_TITLE_MAX, { min: 1, trim: true });
    if ('error' in title) return title.error;
    const question = readEntryText('question', patch.question, ENTRY_QUESTION_MAX);
    if ('error' in question) return question.error;
    const content = readEntryText('content_md', patch.content_md, ENTRY_CONTENT_MAX);
    if ('error' in content) return content.error;
    if (title.text !== undefined) patch.title = title.text;
    if (question.text !== undefined) patch.question = question.text;
    if (content.text !== undefined) patch.content_md = content.text;
    if (version !== e.version)
      return err(409, 'STATE_CONFLICT', { reason: 'version_conflict', current_version: e.version });
    Object.assign(e, patch, {
      version: e.version! + 1,
      excerpt: toExcerpt(patch.content_md ?? e.content_md),
      updated_at: iso(),
    });
    recount();
    persist();
    return HttpResponse.json(e);
  }),
  http.delete(p('/entries/:entryId'), ({ params }) => {
    const e = findEntry(params.entryId as string);
    if (!e) return err(404, 'NOT_FOUND');
    e.deleted = true;
    recount();
    persist();
    return new HttpResponse(null, { status: 204 });
  }),
  // ---- files ----
  http.post(p('/files'), async ({ request }) => {
    if (fallThrough(request) || !request.headers.get('content-type')?.includes('multipart')) return;
    const fd = await request.formData();
    const raw = fd.get('file');
    // jsdom 里解析出的 File 和全局 File 不是同一个构造函数，instanceof 会把合法附件拒掉。
    const f =
      raw && typeof raw !== 'string' && typeof raw.size === 'number' && typeof raw.name === 'string'
        ? raw
        : null;
    if (!f) return err(400, 'VALIDATION_ERROR', { field: 'file' });
    const ext = (f.name.split('.').pop() ?? '').toLowerCase();
    if (!['md', 'txt', 'pdf'].includes(ext)) return err(415, 'UNSUPPORTED_FILE_TYPE', { ext });
    if (f.size > 10 * 1024 * 1024) return err(413, 'PAYLOAD_TOO_LARGE');
    // 与服务端 validateFile 相同：扩展名是 pdf 时，原始前 5 字节必须是 %PDF-。
    // 不看 MIME。文件名里的 scanned 不能代替魔数，伪 PDF 也不能当成扫描件。
    if (ext === 'pdf' && (await pdfMagic(f)) !== '%PDF-') {
      return err(415, 'UNSUPPORTED_FILE_TYPE', { ext });
    }
    // 先判无法解析，再判扫描件。仅文件头没有页对象，不能按整份字数收成 422。
    const pdfKind = ext === 'pdf' ? await sparsePdf(f) : null;
    if (pdfKind === 'sparse') return err(422, 'SCANNED_PDF');
    const id = uuid();
    const purpose = (fd.get('purpose') as string) ?? 'entry';
    // resume：脱敏后清空 extracted_text，removeOriginal 写下 file_deleted_at。
    // organize 见 file_deleted_at 即 404，发生在扣次之前。这里不写入，查找同样 404。
    // jd：非简历分支留下 extracted_text，原文件不删，整理返回 200 和正文。
    // corrupt：解析失败，服务端不留下 extracted_text，整理行同样不写。
    if (
      pdfKind !== 'corrupt' &&
      (purpose === 'entry' || purpose === 'reading' || purpose === 'jd')
    ) {
      st.uploads.push({
        id,
        parse_status: 'done',
        extracted_text: await extractedUploadText(ext, f),
        file_deleted_at: null,
      });
    }
    return HttpResponse.json(
      {
        id,
        purpose,
        filename: f.name,
        mime: f.type,
        size: f.size,
        parse_status: pdfKind === 'corrupt' ? 'failed' : 'done',
        extracted_text_len: pdfKind === 'corrupt' ? 0 : f.size,
        redact_status: null,
        parse_fail_reason: pdfKind === 'corrupt' ? 'corrupt' : null,
        redact_fail_reason: null,
        file_deleted_at: null,
      },
      { status: 201 },
    );
  }),
  http.delete(p('/files/:fileId'), () => new HttpResponse(null, { status: 204 })),
  // ---- organize（同步）。校验与冲突码对齐服务端 organize.ts。 ----
  http.get(p('/organize'), ({ request }) => {
    if (fallThrough(request)) return;
    return listUnconfirmedOrganize();
  }),
  http.post(p('/organize'), ({ request }) => organizeCreate(request)),
  http.post(p('/organize/:taskId/confirm'), ({ params, request }) =>
    organizeConfirm(String(params.taskId), request),
  ),
  // ---- search（关键词匹配；query 含 [mock:degraded] 时降级） ----
  // ?mock= 或非 embed_gate 的 x-mock-scenario 仍交给通用桩（search_degraded 的请求体不是 query）。
  // embed_gate：语义检索只命中 embedding_status=done，命中方式记为 semantic。
  http.post(p('/search'), async ({ request }) => {
    const gate = request.headers.get('x-mock-scenario') === 'embed_gate';
    if (!gate && fallThrough(request)) return;
    const text = await request.text();
    if (!text.trim()) return validationError('body', 'required');
    let raw: unknown;
    try {
      raw = JSON.parse(text) as unknown;
    } catch {
      return validationError('body', 'invalid_json');
    }
    const parsed = parseSearchBody(raw);
    if ('error' in parsed) return parsed.error;
    const spec = parsed.spec;
    const q = spec.query.replace('[mock:degraded]', '').trim();
    const degraded = spec.query.includes('[mock:degraded]') && spec.mode !== 'keyword';
    const hit = st.entries.filter((e) => {
      if (e.deleted) return false;
      if (spec.space_ids?.length && !spec.space_ids.includes(e.space_id ?? '')) return false;
      if (spec.category_ids?.length && !spec.category_ids.includes(e.category_id ?? ''))
        return false;
      if (spec.tags?.length && !spec.tags.every((tag) => e.tags?.includes(tag))) return false;
      if (spec.difficulty && e.difficulty !== spec.difficulty) return false;
      if (!`${e.title}\n${e.content_md}`.includes(q)) return false;
      if (gate && spec.mode === 'semantic' && e.embedding_status !== 'done') return false;
      return true;
    });
    if (spec.sort === 'updated')
      hit.sort(
        (a, c) =>
          (c.updated_at ?? '').localeCompare(a.updated_at ?? '') ||
          (a.id ?? '').localeCompare(c.id ?? ''),
      );
    const off = spec.offset;
    const lim = spec.limit;
    const mark = (s: string) => s.split(q).join(`<mark>${q}</mark>`);
    const matchType: 'keyword' | 'semantic' =
      gate && spec.mode === 'semantic' ? 'semantic' : 'keyword';
    return HttpResponse.json({
      items: hit.slice(off, off + lim).map((e) => ({
        entry: listItem(e),
        score: 1,
        match_type: matchType,
        space_name: st.spaces.find((s) => s.id === e.space_id)?.name,
        category_name: st.categories.find((c) => c.id === e.category_id)?.name ?? null,
        highlights: [mark(e.excerpt ?? '')].filter((h) => h.includes('<mark>')),
      })),
      has_more: off + lim < hit.length,
      total: hit.length,
      mode_used: degraded ? 'keyword' : spec.mode,
      degraded,
    });
  }),
];
