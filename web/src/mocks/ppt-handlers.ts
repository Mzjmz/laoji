/**
 * PPT 有状态 mock。不要注册进 handlers.ts；单测里 server.use(...pptHandlers)。
 * 浏览器 worker 在 browser.ts 里前置这些 handler，e2e 才走 templates/projects/outline/generate。
 * 没有 GET /download，也没有 POST /download-link。
 * x-ppt-e2e 或 mockPpt.e2e：fail 让 generate 返回 502；
 * complete 让 generating 的 GET 变为 succeeded（下载入口未过期）；
 * expired 同样变为 succeeded，但 download_url_expires_at 已过 7 天，文件仍在。
 * x-ppt-e2e: quota 只改 GET /quota 的 ppt_daily（已用 3、剩余 0）。没有这个头时交给后面的 handler。
 */
import { http, HttpResponse, type HttpHandler } from 'msw';
import type { components } from '@/api/generated/schema';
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
let fault: 'upstream' | 'quota' | null = null;

export const mockPpt = {
  calls,
  /** 浏览器 e2e 与请求头 x-ppt-e2e 共用。单测 reset 会清掉。 */
  e2e: null as null | 'complete' | 'fail' | 'expired',
  reset() {
    projects.clear();
    calls.length = 0;
    fault = null;
    this.e2e = null;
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
    if (project.status === 'generating' && (mode === 'complete' || mode === 'expired')) {
      const done = succeeded(project, mode === 'expired');
      projects.set(id, done);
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

type PptE2eWindow = Window & { __laojiMockPpt?: typeof mockPpt };

if (typeof window !== 'undefined') {
  (window as PptE2eWindow).__laojiMockPpt = mockPpt;
}
