/**
 * 设置页导出的浏览器 MSW。挂在 allHandlers 里，盖住 generated 的空桩。
 * 场景只看 x-mock-scenario 或 ?mock=：export_quota、export_expired。
 * export_empty 只作用在 GET /entries，返回空列表，让设置页走空态。不改导出任务。
 * 其它场景返回 undefined，交给后面的 handler。不改业务请求。
 */
import { http, HttpResponse, type HttpHandler } from 'msw';
import { MOCK_BASE, err } from './utils';

const DOWNLOAD_PATH = '/export.md';
const OURS = new Set(['', 'ok', 'export_quota', 'export_expired']);

interface Job {
  id: string;
  scope: 'all' | 'space';
  createdAt: number;
  polls: number;
  lastPollAt: number;
}

const jobs = new Map<string, Job>();

export function resetExportMock() {
  jobs.clear();
}

function scenarioOf(req: Request): string {
  return req.headers.get('x-mock-scenario') ?? new URL(req.url).searchParams.get('mock') ?? '';
}

async function readJson(req: Request): Promise<Record<string, unknown>> {
  try {
    const body = (await req.json()) as unknown;
    return body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function quota() {
  return err(429, 'QUOTA_EXCEEDED', {
    key: 'export_daily',
    limit: 5,
    remaining: 0,
    reset_at: '2026-10-23T16:00:00Z',
  });
}

function jobBody(job: Job, status: 'queued' | 'generating' | 'succeeded', download: string | null) {
  return {
    id: job.id,
    scope: job.scope,
    status,
    download_url: download,
    expires_at:
      status === 'succeeded' ? new Date(job.createdAt + 24 * 60 * 60 * 1000).toISOString() : null,
  };
}

/** 第一次轮询是 generating。约 1 秒后的下一次才是 succeeded，页面能停在进行中。 */
function view(
  job: Job,
  now: number,
): { status: 'generating' | 'succeeded'; download: string | null } {
  const burst = job.polls > 0 && now - job.lastPollAt < 350;
  if (!burst) {
    job.polls += 1;
    job.lastPollAt = now;
  }
  const ready = job.polls >= 2 && now - job.createdAt >= 800;
  if (!ready) return { status: 'generating', download: null };
  return { status: 'succeeded', download: DOWNLOAD_PATH };
}

export const exportHandlers: HttpHandler[] = [
  http.get(`${MOCK_BASE}/entries`, ({ request }) => {
    if (scenarioOf(request) !== 'export_empty') return undefined;
    return HttpResponse.json({ items: [], next_cursor: null });
  }),
  http.post(`${MOCK_BASE}/exports`, async ({ request }) => {
    const scenario = scenarioOf(request);
    if (!OURS.has(scenario)) return undefined;
    if (scenario === 'export_quota') return quota();
    const body = await readJson(request);
    const id = crypto.randomUUID();
    const job: Job = {
      id,
      scope: body.scope === 'space' ? 'space' : 'all',
      createdAt: Date.now(),
      polls: 0,
      lastPollAt: 0,
    };
    jobs.set(id, job);
    return HttpResponse.json(jobBody(job, 'queued', null), {
      status: 202,
      headers: { 'x-export-status': 'queued' },
    });
  }),
  http.get(`${MOCK_BASE}/exports/:exportId`, ({ request, params }) => {
    const scenario = scenarioOf(request);
    if (!OURS.has(scenario)) return undefined;
    if (scenario === 'export_quota') return quota();
    if (scenario === 'export_expired') return err(410, 'GONE', { reason: 'expired' });
    const job = jobs.get(String(params.exportId));
    if (!job) return err(404, 'NOT_FOUND');
    const next = view(job, Date.now());
    return HttpResponse.json(jobBody(job, next.status, next.download), {
      headers: { 'x-export-status': next.status },
    });
  }),
];
