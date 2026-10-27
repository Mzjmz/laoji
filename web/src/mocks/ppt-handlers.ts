/**
 * PPT 有状态 mock。不要注册进 handlers.ts；测试里 server.use(...pptHandlers)。
 * 没有 GET /download，也没有 POST /download-link。
 */
import { http, HttpResponse, type HttpHandler } from 'msw';
import type { components } from '@/api/generated/schema';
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
  reset() {
    projects.clear();
    calls.length = 0;
    fault = null;
  },
  fail(next: 'upstream' | 'quota' | null) {
    fault = next;
  },
};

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
  http.post(`${MOCK_BASE}/ppt/projects/:projectId/generate`, ({ params }) => {
    const id = String(params.projectId);
    record('POST', `/ppt/projects/${id}/generate`);
    const project = projects.get(id);
    if (!project) return err(404, 'NOT_FOUND');
    const count = project.outline?.length ?? 0;
    if (outOfRange(count)) return pagesRange('outline');
    if (takeFault() === 'quota') {
      return err(429, 'QUOTA_EXCEEDED', { key: 'ppt_daily', limit: 3, remaining: 0 });
    }
    const updated: Project = { ...project, status: 'generating', error: null };
    projects.set(id, updated);
    return HttpResponse.json(updated, { status: 202 });
  }),
  http.get(`${MOCK_BASE}/ppt/projects/:projectId`, ({ params }) => {
    const id = String(params.projectId);
    record('GET', `/ppt/projects/${id}`);
    const project = projects.get(id);
    return project ? HttpResponse.json(project) : err(404, 'NOT_FOUND');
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
