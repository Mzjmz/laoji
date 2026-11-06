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
 * x-ppt-quota：ppt / export 给额度卡准备结算前后的 GET /quota；card 只改这一次响应。
 */
import { http, HttpResponse, type HttpHandler } from 'msw';
import type { components } from '@/api/generated/schema';
import { shanghaiQuotaDay } from '@/lib/shanghai-day';
import { STUB } from './fixtures';
import { MOCK_BASE, err } from './utils';

type Project = components['schemas']['PptProject'];
type Page = components['schemas']['OutlinePage'];
type Patch = {
  step?: Project['step'];
  scope?: Partial<Project['scope']>;
  outline?: Page[];
  template_id?: string;
};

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

const projects = new Map<string, Project>();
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
  exportSettled: false,
};

function resetQuota() {
  quotaState.arm = null;
  quotaState.pptUsed = 1;
  quotaState.pptWarn = false;
  quotaState.pptSettled = false;
  quotaState.exportUsed = 1;
  quotaState.exportWarn = false;
  quotaState.exportSettled = false;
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
};

function e2eMode(request: Request): string {
  return request.headers.get('x-ppt-e2e') || mockPpt.e2e || '';
}

/**
 * complete：入口还剩 7 天，完成页画出下载。
 * expired：入口已过 7 天，文件仍留在 30 天窗口里（生成时刻按现在往回推 8 天）。
 */
function succeeded(project: Project, expired = false): Project {
  const at = Date.now();
  const day = 86_400_000;
  return {
    ...project,
    status: 'succeeded',
    step: 'generate',
    error: null,
    file_expires_at: new Date(at + (expired ? 22 : 30) * day).toISOString(),
    download_url_expires_at: new Date(at + (expired ? -8 : 7) * day).toISOString(),
  };
}

/** 生成后第 31 天：入口早关，文件保留期也过了。直调下载仍是 entry_closed，不是 file_deleted。 */
function agedDay31(project: Project): Project {
  const at = Date.now();
  const day = 86_400_000;
  return {
    ...project,
    status: 'succeeded',
    step: 'generate',
    error: null,
    file_expires_at: new Date(at - day).toISOString(),
    download_url_expires_at: new Date(at - 24 * day).toISOString(),
  };
}

function entryClosed(project: Project, now: number): boolean {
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
  quotaState.exportUsed = kind === 'export' ? 3 : 1;
  quotaState.exportWarn = false;
  quotaState.exportSettled = false;
}

/** 这次生成是 ppt_daily 第 2 次成功结算：used=2，warn80 打开，剩余 1。轮询重复打到也只记一次。 */
function notePptSettle() {
  ensureArm('ppt');
  if (quotaState.pptSettled) return;
  quotaState.pptSettled = true;
  quotaState.pptUsed = 2;
  quotaState.pptWarn = true;
}

/** export_daily 上限 5，第 4 次成功结算跨过 floor(5*0.8)=4。重复提交只记一次。 */
function noteExportSettle() {
  ensureArm('export');
  if (quotaState.exportSettled) return;
  quotaState.exportSettled = true;
  quotaState.exportUsed = 4;
  quotaState.exportWarn = true;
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
      quotaItem('export_daily', quotaState.exportUsed, 0, 5, quotaState.exportWarn),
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

const outOfRange = (n: number) => n < 3 || n > 30;

function blank(conversationId: string): Project {
  return {
    id: crypto.randomUUID(),
    conversation_id: conversationId,
    step: 'scope',
    scope: { book_title: '虚构书稿', audience: '团队分享', pages: 12, focus_chapters: [] },
    template_id: 'candy_purple',
    status: 'draft',
    stale_flags: {},
    file_expires_at: null,
    download_url_expires_at: null,
    error: null,
  };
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
    const body = (await readBody(request)) as { conversation_id?: string };
    record('POST', '/ppt/projects', body);
    if (!body?.conversation_id) return err(400, 'VALIDATION_ERROR', { field: 'conversation_id' });
    const project = blank(body.conversation_id);
    projects.set(project.id, project);
    return HttpResponse.json(project, { status: 201 });
  }),
  http.post(`${MOCK_BASE}/ppt/projects/:projectId/outline`, async ({ params }) => {
    const id = String(params.projectId);
    record('POST', `/ppt/projects/${id}/outline`);
    const project = projects.get(id);
    if (!project) return err(404, 'NOT_FOUND');
    const next = takeFault();
    if (next === 'upstream') return err(502, 'AI_UPSTREAM_ERROR');
    if (next === 'quota') {
      return err(429, 'QUOTA_EXCEEDED', { key: 'qa_daily', limit: 50, remaining: 0 });
    }
    const outline: Page[] = Array.from({ length: project.scope.pages }, (_, i) => ({
      title: `第${i + 1}页`,
      points: ['要点一', '要点二'],
    }));
    const updated: Project = { ...project, outline, step: 'outline', stale_flags: {} };
    projects.set(id, updated);
    return HttpResponse.json(updated);
  }),
  http.post(`${MOCK_BASE}/ppt/projects/:projectId/generate`, ({ params, request }) => {
    const id = String(params.projectId);
    record('POST', `/ppt/projects/${id}/generate`);
    const project = projects.get(id);
    if (!project) return err(404, 'NOT_FOUND');
    const count = project.outline?.length ?? 0;
    if (outOfRange(count)) return pagesRange('outline');
    if (e2eMode(request) === 'fail') return err(502, 'AI_UPSTREAM_ERROR');
    if (takeFault() === 'quota') {
      return err(429, 'QUOTA_EXCEEDED', { key: 'ppt_daily', limit: 3, remaining: 0 });
    }
    const updated: Project = { ...project, status: 'generating', error: null };
    projects.set(id, updated);
    return HttpResponse.json(updated, { status: 202 });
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
      return HttpResponse.json(done);
    }
    if (project.status === 'generating' && (mode === 'complete' || mode === 'expired')) {
      const done = succeeded(project, mode === 'expired');
      projects.set(id, done);
      if (mode === 'complete' && request.headers.get('x-ppt-quota') === 'ppt') notePptSettle();
      return HttpResponse.json(done);
    }
    return HttpResponse.json(project);
  }),
  http.patch(`${MOCK_BASE}/ppt/projects/:projectId`, async ({ request, params }) => {
    const id = String(params.projectId);
    const body = (await readBody(request)) as Patch;
    record('PATCH', `/ppt/projects/${id}`, body);
    const project = projects.get(id);
    if (!project) return err(404, 'NOT_FOUND');
    if (body.scope?.pages !== undefined && outOfRange(body.scope.pages))
      return pagesRange('scope.pages');
    if (body.outline && outOfRange(body.outline.length)) return pagesRange('outline');
    const updated: Project = {
      ...project,
      scope: body.scope ? { ...project.scope, ...body.scope } : project.scope,
      outline: body.outline ?? project.outline,
      template_id: body.template_id ?? project.template_id,
      step: body.step ?? project.step,
    };
    projects.set(id, updated);
    return HttpResponse.json(updated);
  }),
];

const SIGN_HOST = 'https://storage.local.test';

/**
 * 浏览器 e2e 才挂。没有 x-ppt-link / x-ppt-quota 时返回 undefined，后面的桩照旧。
 * pptHandlers 里的 GET /quota（x-ppt-e2e=quota）仍在后面，两条互不吞掉。
 * 不放进 pptHandlers，单测「mock 不挂下载路由」保持不变。
 */
export const pptLinkHandlers: HttpHandler[] = [
  http.get(`${MOCK_BASE}/quota`, ({ request }) => {
    const mode = request.headers.get('x-ppt-quota');
    if (mode === 'card') return HttpResponse.json(cardQuota());
    if (mode === 'ppt' || mode === 'export') ensureArm(mode);
    if (!quotaState.arm) return undefined;
    return HttpResponse.json(armedQuota());
  }),
  http.post(`${MOCK_BASE}/exports`, ({ request }) => {
    if (request.headers.get('x-ppt-quota') !== 'export') return undefined;
    noteExportSettle();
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
