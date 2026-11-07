/**
 * PPT 有状态 mock。不要注册进 handlers.ts；单测里 server.use(...pptHandlers)。
 * 浏览器 worker 在 browser.ts 里前置这些 handler，e2e 才走 templates/projects/outline/generate。
 * pptHandlers 没有 GET /download，也没有 POST /download-link（AC-12-5 仍这样断言）。
 * 现签在 pptLinkHandlers：没有请求头 x-ppt-link=fresh 时放行，交给后面的桩。
 * x-ppt-e2e 或 mockPpt.e2e：fail 让 generate 返回 502；
 * complete 让 generating 的 GET 变为 succeeded（下载入口未过期）；
 * expired 同样变为 succeeded，但 download_url_expires_at 已过 7 天，文件仍在；
 * day31 把已生成或生成中的项目改成第 31 天（入口与文件都已过）。
 * x-ppt-e2e: quota 只改 pptHandlers 里 GET /quota 的 ppt_daily（已用 3、剩余 0）。没有这个头时交给后面的 handler。
 * x-ppt-quota：ppt 给额度卡准备结算前后的 GET /quota；export 与 export-handlers 共用 export_daily；card 只改这一次响应。
 * POST 只接受 mockChat 里的读书会话：没有这条会话是 404，其它类型是 400 not_reading。
 * PATCH 会写 stale_flags；空 body、未到达的 step 都是 400。
 * POST generate：无大纲、未选模板、stale 的大纲或模板都是 400，不进入 generating。
 */
import { http, HttpResponse, type HttpHandler } from 'msw';
import type { components } from '@/api/generated/schema';
import { stickyWarn80 } from '@/lib/quota-warn';
import { shanghaiQuotaDay } from '@/lib/shanghai-day';
import { mockChat } from './fe-b-chat';
import { primeExportArm, readExportLedger } from './export-handlers';
import { STUB } from './fixtures';
import { MOCK_BASE, err } from './utils';

type Project = components['schemas']['PptProject'];
type Page = components['schemas']['OutlinePage'];
type Step = Project['step'];
type Flags = Record<string, boolean>;
/** 响应里的 template_id 在未选时仍是糖果紫。templateSelected 才是「已经点选」。 */
interface Stored {
  id: string;
  conversation_id: string;
  step: Step;
  scope: Project['scope'];
  outline?: Page[];
  template_id: string;
  templateSelected: boolean;
  status: Project['status'];
  stale_flags: Flags;
  file_expires_at: string | null;
  download_url_expires_at: string | null;
  error: string | null;
  hasFile: boolean;
}

export interface PptCall {
  method: string;
  path: string;
  body?: unknown;
}

const TEMPLATES: components['schemas']['PptTemplate'][] = [
  { id: 'candy_purple', name: '糖果紫', thumbnail_url: '/ppt/thumbnails/candy_purple.svg' },
  { id: 'ink_wash', name: '水墨雅致', thumbnail_url: '/ppt/thumbnails/ink_wash.svg' },
  { id: 'clear_blue', name: '清爽蓝', thumbnail_url: '/ppt/thumbnails/clear_blue.svg' },
];
const TEMPLATE_IDS: readonly string[] = TEMPLATES.map((item) => item.id);
const STEPS: Step[] = ['scope', 'outline', 'template', 'generate'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const projects = new Map<string, Stored>();
const calls: PptCall[] = [];
const linkCounts = new Map<string, { day: string; count: number }>();
let fault: 'upstream' | 'quota' | null = null;

type QuotaArm = 'ppt' | 'export';
const quotaState = {
  arm: null as QuotaArm | null,
  pptUsed: 1,
  pptWarn: false,
  pptSettled: false,
  exportUsed: 1,
  exportWarn: false,
};

function resetQuota() {
  quotaState.arm = null;
  quotaState.pptUsed = 1;
  quotaState.pptWarn = false;
  quotaState.pptSettled = false;
  quotaState.exportUsed = 1;
  quotaState.exportWarn = false;
  linkCounts.clear();
}

export const mockPpt = {
  calls,
  /** 浏览器 e2e 与请求头 x-ppt-e2e 共用。单测 reset 会清掉。 */
  e2e: null as null | 'complete' | 'fail' | 'expired',
  reset() {
    projects.clear();
    calls.length = 0;
    fault = null;
    this.e2e = null;
    resetQuota();
  },
  fail(next: 'upstream' | 'quota' | null) {
    fault = next;
  },
  /** 单测直接改已存 scope.pages。PATCH 已拒绝 2 与 31，outline 仍对仓储越界返回 pages_range。 */
  setScopePages(id: string, pages: number) {
    const project = projects.get(id);
    if (!project) throw new Error('missing ppt project');
    project.scope = { ...project.scope, pages };
  },
};

function e2eMode(request: Request): string {
  return request.headers.get('x-ppt-e2e') || mockPpt.e2e || '';
}

/**
 * complete：入口还剩 7 天，完成页画出下载。
 * expired：入口已过 7 天，文件仍留在 30 天窗口里（生成时刻按现在往回推 8 天）。
 */
function succeeded(project: Stored, expired = false): Stored {
  const at = Date.now();
  const day = 86_400_000;
  const stale_flags = { ...project.stale_flags };
  delete stale_flags.generate;
  return {
    ...project,
    status: 'succeeded',
    step: 'generate',
    error: null,
    hasFile: true,
    stale_flags,
    file_expires_at: new Date(at + (expired ? 22 : 30) * day).toISOString(),
    download_url_expires_at: new Date(at + (expired ? -8 : 7) * day).toISOString(),
  };
}

/** 生成后第 31 天：入口早关，文件保留期也过了。直调下载仍是 entry_closed，不是 file_deleted。 */
function agedDay31(project: Stored): Stored {
  const at = Date.now();
  const day = 86_400_000;
  const stale_flags = { ...project.stale_flags };
  delete stale_flags.generate;
  return {
    ...project,
    status: 'succeeded',
    step: 'generate',
    error: null,
    hasFile: true,
    stale_flags,
    file_expires_at: new Date(at - day).toISOString(),
    download_url_expires_at: new Date(at - 24 * day).toISOString(),
  };
}

function entryClosed(project: Stored, now: number): boolean {
  const entry = project.download_url_expires_at
    ? Date.parse(project.download_url_expires_at)
    : Number.NaN;
  if (!Number.isFinite(entry) || now >= entry) return true;
  const file = project.file_expires_at ? Date.parse(project.file_expires_at) : Number.NaN;
  return Number.isFinite(file) && now >= file;
}

function ensureArm(kind: QuotaArm) {
  if (quotaState.arm === kind) return;
  quotaState.arm = kind;
  quotaState.pptUsed = 1;
  quotaState.pptWarn = false;
  quotaState.pptSettled = false;
  quotaState.exportUsed = 1;
  quotaState.exportWarn = false;
  if (kind === 'export') primeExportArm();
}

/** 这次生成是 ppt_daily 第 2 次成功结算：used=2，warn80 打开，剩余 1。轮询重复打到也只记一次。 */
function notePptSettle() {
  ensureArm('ppt');
  if (quotaState.pptSettled) return;
  quotaState.pptSettled = true;
  quotaState.pptUsed = 2;
  quotaState.pptWarn = true;
}

function exportQuotaItem() {
  if (quotaState.arm !== 'export') {
    return quotaItem('export_daily', quotaState.exportUsed, 0, 5, quotaState.exportWarn);
  }
  const row = readExportLedger();
  return quotaItem('export_daily', row.used, 0, 5, stickyWarn80(row.used, 5, row.warned));
}

function quotaItem(
  key: string,
  used: number,
  reserved: number,
  limit: number,
  warn80: boolean,
  remaining = Math.max(0, limit - (used + reserved)),
) {
  return { key, used, reserved, limit, remaining, warn80 };
}

function armedQuota() {
  return {
    date: '2026-10-23',
    reset_at: '2026-10-23T16:00:00Z',
    items: [
      quotaItem('qa_daily', 0, 0, 50, false),
      quotaItem('organize_daily', 0, 0, 30, false),
      quotaItem('jobprep_daily', 2, 0, 10, false),
      quotaItem('questions_daily', 0, 0, 5, false),
      quotaItem('ppt_daily', quotaState.pptUsed, 0, 3, quotaState.pptWarn),
      exportQuotaItem(),
    ],
  };
}

/** AC-16-10：响应里的 remaining 故意偏大，额度卡按上限−(已结算+预留) 自己算。 */
function cardQuota() {
  return {
    date: '2026-10-23',
    reset_at: '2026-10-23T16:00:00Z',
    items: [
      quotaItem('qa_daily', 0, 0, 50, false),
      quotaItem('organize_daily', 0, 0, 30, false),
      quotaItem('jobprep_daily', 7, 1, 10, false, 99),
      quotaItem('questions_daily', 0, 0, 5, false),
      quotaItem('ppt_daily', 1, 1, 3, false, 99),
      quotaItem('export_daily', 0, 0, 5, false),
    ],
  };
}

const takeFault = () => {
  const current = fault;
  fault = null;
  return current;
};

const record = (method: string, path: string, body?: unknown) => {
  calls.push(body === undefined ? { method, path } : { method, path, body });
};

async function readBody(request: Request): Promise<unknown> {
  const text = await request.text();
  return text ? (JSON.parse(text) as unknown) : undefined;
}

const pagesRange = (field: 'scope.pages' | 'outline') =>
  err(400, 'VALIDATION_ERROR', { field, reason: 'pages_range' });
const invalid = (field: string, reason: string) => err(400, 'VALIDATION_ERROR', { field, reason });

const outOfRange = (n: number) => n < 3 || n > 30;

function view(project: Stored): Project {
  return {
    id: project.id,
    conversation_id: project.conversation_id,
    step: project.step,
    scope: project.scope,
    ...(project.outline ? { outline: project.outline } : {}),
    template_id: project.template_id,
    status: project.status,
    stale_flags: { ...project.stale_flags },
    file_expires_at: project.file_expires_at,
    download_url_expires_at: project.download_url_expires_at,
    error: project.error,
  };
}

function clearFlag(flags: Flags, key: string): Flags {
  if (!flags[key]) return flags;
  const next = { ...flags };
  delete next[key];
  return next;
}

/** 范围真的变了才把后面的步骤标过期。还没有的步骤不标。 */
function staleAfterScope(
  flags: Flags,
  state: { hasOutline: boolean; templateSelected: boolean; hasFile: boolean },
): Flags {
  const next = { ...flags };
  if (state.hasOutline) next.outline = true;
  if (state.templateSelected) next.template = true;
  if (state.hasFile) next.generate = true;
  return next;
}

function blank(conversationId: string, bookTitle: string): Stored {
  return {
    id: crypto.randomUUID(),
    conversation_id: conversationId,
    step: 'scope',
    scope: { book_title: bookTitle, audience: '团队分享', pages: 12, focus_chapters: [] },
    template_id: 'candy_purple',
    templateSelected: false,
    status: 'draft',
    stale_flags: {},
    file_expires_at: null,
    download_url_expires_at: null,
    error: null,
    hasFile: false,
  };
}

function readingBook(conversationId: string): string | ReturnType<typeof err> {
  if (!UUID_RE.test(conversationId)) return invalid('conversation_id', 'must_be_uuid');
  const conv = mockChat.state.convs.find((item) => item.id === conversationId && !item.deleted);
  if (!conv) return err(404, 'NOT_FOUND');
  if (conv.type !== 'reading') return invalid('conversation_id', 'not_reading');
  return conv.book_title ?? '';
}

export const pptHandlers: HttpHandler[] = [
  http.get(`${MOCK_BASE}/quota`, ({ request }) => {
    if (request.headers.get('x-ppt-e2e') !== 'quota') return undefined;
    const base = STUB.getQuota;
    if (!base?.items) return undefined;
    return HttpResponse.json({
      date: base.date,
      reset_at: base.reset_at,
      items: base.items.map((row) =>
        row.key === 'ppt_daily'
          ? { ...row, used: 3, reserved: 0, limit: 3, remaining: 0, warn80: false }
          : row,
      ),
    });
  }),
  http.get(`${MOCK_BASE}/ppt/templates`, () => {
    record('GET', '/ppt/templates');
    return HttpResponse.json(TEMPLATES);
  }),
  http.post(`${MOCK_BASE}/ppt/projects`, async ({ request }) => {
    const body = (await readBody(request)) as { conversation_id?: string } | undefined;
    record('POST', '/ppt/projects', body);
    const conversationId = body?.conversation_id;
    if (!conversationId) return invalid('conversation_id', 'must_be_uuid');
    const book = readingBook(conversationId);
    if (typeof book !== 'string') return book;
    const project = blank(conversationId, book);
    projects.set(project.id, project);
    return HttpResponse.json(view(project), { status: 201 });
  }),
  http.post(`${MOCK_BASE}/ppt/projects/:projectId/outline`, async ({ params }) => {
    const id = String(params.projectId);
    record('POST', `/ppt/projects/${id}/outline`);
    const project = projects.get(id);
    if (!project) return err(404, 'NOT_FOUND');
    // 与 generatePptOutline 相同：先页数，再章节。400 不消耗 fault，也不写大纲。
    const pages = project.scope.pages ?? 12;
    const chapters = project.scope.focus_chapters ?? [];
    if (pages < 3 || pages > 30) return pagesRange('scope.pages');
    if (!chapters.length) return invalid('scope.focus_chapters', 'min_items_1');
    const next = takeFault();
    if (next === 'upstream') return err(502, 'AI_UPSTREAM_ERROR');
    if (next === 'quota') {
      return err(429, 'QUOTA_EXCEEDED', { key: 'qa_daily', limit: 50, remaining: 0 });
    }
    const outline: Page[] = Array.from({ length: pages }, (_, i) => ({
      title: `第${i + 1}页`,
      points: ['要点一', '要点二'],
    }));
    const stale_flags = { ...clearFlag(project.stale_flags, 'outline') };
    if (project.hasFile) stale_flags.generate = true;
    const updated: Stored = { ...project, outline, step: 'outline', stale_flags };
    projects.set(id, updated);
    return HttpResponse.json(view(updated));
  }),
  http.post(`${MOCK_BASE}/ppt/projects/:projectId/generate`, ({ params, request }) => {
    const id = String(params.projectId);
    record('POST', `/ppt/projects/${id}/generate`);
    const project = projects.get(id);
    if (!project) return err(404, 'NOT_FOUND');
    if (!project.outline) return invalid('outline', 'required');
    if (outOfRange(project.outline.length)) return pagesRange('outline');
    if (!project.templateSelected || !project.template_id)
      return invalid('template_id', 'required');
    if (project.stale_flags.outline || project.stale_flags.template) {
      return invalid('stale_flags', 'needs_confirm');
    }
    if (!TEMPLATE_IDS.includes(project.template_id)) return invalid('template_id', 'unknown');
    if (e2eMode(request) === 'fail') return err(502, 'AI_UPSTREAM_ERROR');
    if (takeFault() === 'quota') {
      return err(429, 'QUOTA_EXCEEDED', { key: 'ppt_daily', limit: 3, remaining: 0 });
    }
    if (project.status === 'generating') return HttpResponse.json(view(project), { status: 202 });
    const updated: Stored = { ...project, status: 'generating', error: null };
    projects.set(id, updated);
    return HttpResponse.json(view(updated), { status: 202 });
  }),
  http.get(`${MOCK_BASE}/ppt/projects/:projectId`, ({ params, request }) => {
    const id = String(params.projectId);
    record('GET', `/ppt/projects/${id}`);
    const project = projects.get(id);
    if (!project) return err(404, 'NOT_FOUND');
    const mode = e2eMode(request);
    if (mode === 'day31' && (project.status === 'generating' || project.status === 'succeeded')) {
      const done = agedDay31(project);
      projects.set(id, done);
      return HttpResponse.json(view(done));
    }
    if (project.status === 'generating' && (mode === 'complete' || mode === 'expired')) {
      const done = succeeded(project, mode === 'expired');
      projects.set(id, done);
      if (mode === 'complete' && request.headers.get('x-ppt-quota') === 'ppt') notePptSettle();
      return HttpResponse.json(view(done));
    }
    return HttpResponse.json(view(project));
  }),
  http.patch(`${MOCK_BASE}/ppt/projects/:projectId`, async ({ request, params }) => {
    const id = String(params.projectId);
    const body = (await readBody(request)) as Record<string, unknown> | undefined;
    record('PATCH', `/ppt/projects/${id}`, body);
    const project = projects.get(id);
    if (!project) return err(404, 'NOT_FOUND');
    if (body === undefined) return invalid('body', 'required');
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      return invalid('body', 'must_be_object');
    }
    if (!['step', 'scope', 'outline', 'template_id'].some((key) => body[key] !== undefined)) {
      return invalid('body', 'empty');
    }
    const scopeRaw = body.scope;
    if (scopeRaw !== undefined) {
      if (typeof scopeRaw !== 'object' || scopeRaw === null || Array.isArray(scopeRaw)) {
        return invalid('scope', 'must_be_object');
      }
      const pages = (scopeRaw as { pages?: number }).pages;
      if (pages !== undefined && outOfRange(pages)) return pagesRange('scope.pages');
    }
    const outlineRaw = body.outline;
    if (outlineRaw !== undefined) {
      if (!Array.isArray(outlineRaw)) return invalid('outline', 'must_be_array');
      if (outOfRange(outlineRaw.length)) return pagesRange('outline');
    }
    const templateRaw = body.template_id;
    if (
      templateRaw !== undefined &&
      (typeof templateRaw !== 'string' || !TEMPLATE_IDS.includes(templateRaw))
    ) {
      return invalid('template_id', 'invalid_enum');
    }
    const stepRaw = body.step;
    if (
      stepRaw !== undefined &&
      (typeof stepRaw !== 'string' || !STEPS.includes(stepRaw as Step))
    ) {
      return invalid('step', 'invalid_enum');
    }

    let scope = project.scope;
    let outline = project.outline;
    let templateId = project.template_id;
    let templateSelected = project.templateSelected;
    let stale_flags = { ...project.stale_flags };
    let touched = false;
    if (scopeRaw !== undefined) {
      const next = { ...project.scope, ...(scopeRaw as Partial<Project['scope']>) };
      if (JSON.stringify(next) !== JSON.stringify(scope)) {
        stale_flags = staleAfterScope(stale_flags, {
          hasOutline: Boolean(outline),
          templateSelected,
          hasFile: project.hasFile,
        });
        touched = true;
      }
      scope = next;
    }
    if (outlineRaw !== undefined) {
      outline = outlineRaw as Page[];
      stale_flags = clearFlag(stale_flags, 'outline');
      if (project.hasFile) stale_flags = { ...stale_flags, generate: true };
      touched = true;
    }
    if (typeof templateRaw === 'string') {
      if (project.hasFile && templateRaw !== templateId)
        stale_flags = { ...stale_flags, generate: true };
      templateId = templateRaw;
      templateSelected = true;
      stale_flags = clearFlag(stale_flags, 'template');
      touched = true;
    }
    let step = project.step;
    if (typeof stepRaw === 'string') {
      step = stepRaw as Step;
      if (step === 'outline' && !outline) return invalid('step', 'not_reached');
      if (step === 'template' && !templateSelected) return invalid('step', 'not_reached');
      if (step === 'generate' && project.status !== 'succeeded')
        return invalid('step', 'not_reached');
    }
    const updated: Stored = {
      ...project,
      scope,
      outline,
      template_id: templateId,
      templateSelected,
      step,
      stale_flags: touched ? stale_flags : project.stale_flags,
    };
    projects.set(id, updated);
    return HttpResponse.json(view(updated));
  }),
];

const SIGN_HOST = 'https://storage.local.test';

/**
 * 浏览器 e2e 才挂。没有 x-ppt-link / x-ppt-quota 时返回 undefined，后面的桩照旧。
 * pptHandlers 里的 GET /quota（x-ppt-e2e=quota）仍在后面，两条互不吞掉。
 * 不放进 pptHandlers，单测「mock 不挂下载路由」保持不变。
 * x-ppt-quota=export 只把 export_daily 已用抬到 3。第 4 次成功结算在导出任务变为 succeeded 时写入同一份账。
 */
export const pptLinkHandlers: HttpHandler[] = [
  http.get(`${MOCK_BASE}/quota`, ({ request }) => {
    const mode = request.headers.get('x-ppt-quota');
    if (mode === 'card') return HttpResponse.json(cardQuota());
    if (mode === 'ppt' || mode === 'export') ensureArm(mode);
    if (mode === 'export') primeExportArm();
    if (!quotaState.arm) return undefined;
    return HttpResponse.json(armedQuota());
  }),
  http.post(`${MOCK_BASE}/exports`, ({ request }) => {
    if (request.headers.get('x-ppt-quota') !== 'export') return undefined;
    ensureArm('export');
    primeExportArm();
    return undefined;
  }),
  http.post(`${MOCK_BASE}/ppt/projects/:projectId/download-link`, ({ params, request }) => {
    if (request.headers.get('x-ppt-link') !== 'fresh') return undefined;
    const id = String(params.projectId);
    record('POST', `/ppt/projects/${id}/download-link`);
    const project = projects.get(id);
    if (!project || project.status !== 'succeeded') return err(404, 'NOT_FOUND');
    const now = Date.now();
    if (entryClosed(project, now)) return err(410, 'GONE', { reason: 'entry_closed' });
    const day = shanghaiQuotaDay();
    const prev = linkCounts.get(id);
    const used = prev && prev.day === day ? prev.count : 0;
    if (used >= 10) {
      return err(429, 'QUOTA_EXCEEDED', {
        key: 'ppt_link_reissue',
        limit: 10,
        remaining: 0,
        reset_at: '2026-10-23T16:00:00Z',
      });
    }
    linkCounts.set(id, { day, count: used + 1 });
    const exp = now + 10 * 60 * 1000;
    const token = crypto.randomUUID().replace(/-/g, '');
    const url = `${SIGN_HOST}/storage/v1/object/sign/ppt/${id}.pptx?token=${token}&exp=${exp}`;
    return HttpResponse.json({ url, expires_at: new Date(exp).toISOString() });
  }),
];

type PptE2eWindow = Window & { __laojiMockPpt?: typeof mockPpt };

if (typeof window !== 'undefined') {
  (window as PptE2eWindow).__laojiMockPpt = mockPpt;
}
