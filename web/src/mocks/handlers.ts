import { http, HttpResponse, delay, type HttpHandler } from 'msw';
import { shouldLogWarn80, stickyWarn80 } from '@/lib/quota-warn';
import { MOCK_BASE, err } from './utils';
import { ERROR_STATUS, ROUTES } from './generated/routes';
import { STUB, newJobCard, now, type JobCard } from './fixtures';
import type { ErrorCode } from '@/lib/errors';
export { MOCK_BASE, err };

/** mock 场景：URL ?mock=xxx、请求头 x-mock-scenario 或 setMockScenario() 设置。 */
export type Scenario =
  | 'ok'
  | 'step2_fail'
  | 'step3_fail'
  | 'step1_fail'
  | 'quota_exhausted'
  | 'task_in_progress'
  | 'retry_expired'
  | 'retry_limit_card'
  | 'retry_limit_user'
  | 'circuit_open'
  | 'too_fast'
  | 'redact_failed'
  | 'resume_upload_disabled'
  | 'ppt_file_deleted'
  | 'ppt_entry_closed'
  | 'ppt_link_limit'
  | 'unauthorized'
  | 'account_disabled'
  | 'not_invited'
  | 'otp_invalid'
  | 'name_exists'
  | 'sse_interrupt'
  | 'sse_error'
  | 'sse_circuit_open'
  | 'sse_no_kb'
  | 'search_degraded';
let current: Scenario = 'ok';
/** POST /events 连续返回多少次 429。injectEvents429(n, seconds) 注入，每次命中减一，之后恢复 202。 */
let events429Left = 0;
let eventsRetryAfter = 1;
const eventPosts: { status: number; body: unknown }[] = [];
export const injectEvents429 = (times: number, retryAfter = 1) => {
  events429Left = times;
  eventsRetryAfter = retryAfter;
};
export const _eventPosts = () => eventPosts;
export const setMockScenario = (s: Scenario) => {
  current = s;
};
const scenarioOf = (req: Request): Scenario =>
  (req.headers.get('x-mock-scenario') as Scenario) ||
  (new URL(req.url).searchParams.get('mock') as Scenario) ||
  current;

const toMsw = (p: string) => MOCK_BASE + p.replace(/\{(\w+)\}/g, ':$1');

/** openapi QUOTA_EXCEEDED + 附录 F：details.key=ppt_link_reissue，每天 10 次。 */
const pptLinkLimit = () =>
  err(429, 'QUOTA_EXCEEDED', {
    key: 'ppt_link_reissue',
    limit: 10,
    remaining: 0,
    reset_at: '2026-10-23T16:00:00Z',
  });

// ---- 岗位卡内存状态机：每次 GET 推进一步，模拟服务端自动推进 1→2→3 ----
type CardRun = { card: JobCard; scenario: Scenario; ticks: number; charged?: boolean };
const cards = new Map<string, CardRun>();
/** fixtures 里 jobprep_daily.used。本文件只在步骤 1、2 都 ok 后往上加。 */
const JOBPREP_ROW = STUB.getQuota?.items?.find((row) => row.key === 'jobprep_daily');
const JOBPREP_BASE = JOBPREP_ROW?.used ?? 0;
const JOBPREP_LIMIT = JOBPREP_ROW?.limit ?? 0;
let jobprepUsed = JOBPREP_BASE;
let jobprepWarnLogged = false;
const resetHooks: (() => void)[] = [];
/** 其他线的有状态 mock（如 FE-B 的 mockAuth）在 src/mocks/index.ts 里注册 reset。 */
export const registerMockReset = (fn: () => void) => {
  resetHooks.push(fn);
};
export const resetMockState = () => {
  cards.clear();
  current = 'ok';
  events429Left = 0;
  eventsRetryAfter = 1;
  eventPosts.length = 0;
  jobprepUsed = JOBPREP_BASE;
  jobprepWarnLogged = false;
  resetHooks.forEach((f) => f());
};
const ORDER = ['breakdown', 'match', 'plan'] as const;
/** 轮询推进时同步 phase：generating→running，partial→awaiting_retry，failed→failed，ready→done。 */
function applyPhase(c: JobCard) {
  if (c.analyze_status === 'generating') c.phase = 'running';
  else if (c.analyze_status === 'partial') c.phase = 'awaiting_retry';
  else if (c.analyze_status === 'failed') c.phase = 'failed';
  else if (c.analyze_status === 'ready') c.phase = 'done';
}
function advance(st: CardRun) {
  const c = st.card;
  const ss = c.step_status!;
  if (c.analyze_status !== 'generating') return;
  const i = ORDER.findIndex((k) => ss[k] === 'running' || ss[k] === 'pending');
  if (i < 0) {
    applyPhase(c);
    return;
  }
  const k = ORDER[i];
  if (ss[k] === 'pending') {
    ss[k] = 'running';
    applyPhase(c);
    return;
  }
  const fail =
    (st.scenario === 'step1_fail' && k === 'breakdown') ||
    (st.scenario === 'step2_fail' && k === 'match') ||
    (st.scenario === 'step3_fail' && k === 'plan');
  if (fail) {
    ss[k] = 'failed';
    if (k === 'breakdown') {
      c.analyze_status = 'failed';
      ss.match = 'skipped';
      ss.plan = 'skipped';
    } else {
      c.analyze_status = 'partial';
      if (k === 'match') ss.plan = 'skipped';
    }
    c.last_error = 'AI_UPSTREAM_ERROR';
    st.scenario = 'ok'; // 失败一次后，重试可成功
    applyPhase(c);
    return;
  }
  ss[k] = 'ok';
  // 步骤 1、2 都 ok 时本轮计 1 次。步骤 3 失败不退；已经计过的重试不再加。
  if (k === 'match' && ss.breakdown === 'ok' && !st.charged) {
    st.charged = true;
    jobprepUsed += 1;
    if (shouldLogWarn80(jobprepUsed, JOBPREP_LIMIT, jobprepWarnLogged)) jobprepWarnLogged = true;
  }
  c.progress = k === 'breakdown' ? 50 : k === 'plan' ? 100 : c.progress;
  if (k === 'plan') {
    c.analyze_status = 'ready';
    c.match_score = 72;
    c.match_basis = 'none';
    c.last_error = null;
  }
  applyPhase(c);
}
function startRun(id: string, s: Scenario, fromStep?: (typeof ORDER)[number]) {
  const st = cards.get(id) ?? { card: newJobCard({ id }), scenario: s, ticks: 0 };
  st.scenario = s;
  // 整卡重跑是新的一轮。单步重试沿用本轮是否已计次。
  if (!fromStep) st.charged = false;
  st.card.analyze_status = 'generating';
  applyPhase(st.card);
  const from = fromStep ? ORDER.indexOf(fromStep) : 0;
  ORDER.forEach((k, i) => {
    if (i >= from) st.card.step_status![k] = 'pending';
  });
  st.card.updated_at = now();
  cards.set(id, st);
  return st.card;
}
/** 前置检查：生成类接口共用的错误场景。 */
function precheck(s: Scenario, retry = false) {
  if (s === 'circuit_open') return err(503, 'AI_CIRCUIT_OPEN');
  if (s === 'too_fast')
    return err(429, 'RATE_LIMITED', { scope: 'jobprep' }, { 'Retry-After': '60' });
  if (s === 'task_in_progress') return err(409, 'TASK_IN_PROGRESS', { phase: 'running' });
  if (!retry && s === 'quota_exhausted')
    return err(429, 'QUOTA_EXCEEDED', {
      key: 'jobprep_daily',
      limit: 10,
      remaining: 0,
      reset_at: '2026-10-23T16:00:00Z',
      kind: 'jobprep_daily',
    });
  if (retry && s === 'retry_expired') return err(409, 'RETRY_EXPIRED');
  if (retry && s === 'retry_limit_card') return err(429, 'RETRY_LIMIT', { scope: 'card' });
  if (retry && s === 'retry_limit_user') return err(429, 'RETRY_LIMIT', { scope: 'user' });
  return null;
}

/**
 * 通用注入（排在最前）：
 * - ?mock_error=QUOTA_EXCEEDED 或头 x-mock-error：返回该错误码（状态码取 openapi x-error-codes；?mock_status 可覆盖），
 *   附加 details 用 ?mock_details={"scope":"user"}（JSON）。
 * - ?mock_delay=3000 或头 x-mock-delay：慢响应，延迟后继续走后续 handler。
 */
const injector: HttpHandler = http.all(MOCK_BASE + '/*', async ({ request }) => {
  const u = new URL(request.url);
  const ms = Number(u.searchParams.get('mock_delay') ?? request.headers.get('x-mock-delay') ?? 0);
  if (ms > 0) await delay(ms);
  const code = (u.searchParams.get('mock_error') ??
    request.headers.get('x-mock-error')) as ErrorCode | null;
  if (code) {
    const status = Number(u.searchParams.get('mock_status')) || ERROR_STATUS[code] || 400;
    let details: Record<string, unknown> | undefined;
    try {
      details = JSON.parse(u.searchParams.get('mock_details') ?? 'null') ?? undefined;
    } catch {
      details = undefined;
    }
    return err(
      status,
      code,
      details,
      code === 'RATE_LIMITED' ? { 'Retry-After': '60' } : undefined,
    );
  }
  return undefined;
});

const sse = (events: [string, unknown][], cutAfter?: number) =>
  new ReadableStream<Uint8Array>({
    start(c) {
      const enc = new TextEncoder();
      events.forEach(([e, d], i) => {
        if (cutAfter !== undefined && i >= cutAfter) return;
        c.enqueue(enc.encode(`event: ${e}\ndata: ${JSON.stringify(d)}\n\n`));
      });
      c.close(); // cutAfter 时没有 done → 前端判定中断
    },
  });

/** redact_failed：按无简历继续，并带上 openapi 要求的失败原因。 */
function markRedactFailed(card: JobCard) {
  card.has_resume = false;
  card.redact_status = 'failed';
  card.redact_fail_reason = 'strong_rule_hit';
}

/** POST /files 201。封闭匹配 UploadFile：列出的字段都要出现。 */
function uploadFileBody(redactFailed: boolean) {
  return {
    id: crypto.randomUUID(),
    purpose: 'resume' as const,
    filename: redactFailed ? 'redact-failed.txt' : 'mock.pdf',
    mime: redactFailed ? 'text/plain' : 'application/pdf',
    size: redactFailed ? 32 : 100,
    parse_status: 'done' as const,
    extracted_text_len: 0,
    redact_status: redactFailed ? ('failed' as const) : ('ok' as const),
    parse_fail_reason: null,
    redact_fail_reason: redactFailed ? ('strong_rule_hit' as const) : null,
    file_deleted_at: redactFailed ? now() : null,
    redacted_count: redactFailed ? 0 : 1,
  };
}

/** openapi JobCardSummary。列表不带 jd_text 等详情字段。 */
function jobCardSummary(c: JobCard) {
  return {
    id: c.id,
    phase: c.phase,
    title: c.title,
    company: c.company,
    has_resume: c.has_resume,
    analyze_status: c.analyze_status,
    step_status: c.step_status,
    questions_status: c.questions_status,
    match_score: c.match_score,
    match_basis: c.match_basis,
    confidence: c.confidence,
    progress: c.progress,
    updated_at: c.updated_at,
  };
}
async function readBody(request: Request): Promise<Record<string, unknown>> {
  try {
    const body = await request.json();
    return body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

type EventsFieldError = { field: string; reason: string };
type EventsObj =
  { ok: true; value: Record<string, unknown> } | { ok: false; error: EventsFieldError };
type EventsStr = { ok: true; value: string } | { ok: false; error: EventsFieldError };

/** 与 trackEvents（events.ts:7-9、26-49）同一套名字、条数和 props 上限。 */
const EVENT_NAME_RE = /^[a-z][a-z0-9_]{1,63}$/;
const EVENT_CTX_KEYS = ['page', 'app_version', 'session_id'] as const;
const MAX_EVENT_ITEMS = 50;
const MAX_EVENT_PROPS_BYTES = 4096;

function eventsObject(v: unknown, field: string): EventsObj {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) {
    return { ok: false, error: { field, reason: 'must_be_object' } };
  }
  return { ok: true, value: v as Record<string, unknown> };
}

function eventsString(v: unknown, field: string, max?: number): EventsStr {
  if (typeof v !== 'string') return { ok: false, error: { field, reason: 'must_be_string' } };
  if (max !== undefined && [...v].length > max) {
    return { ok: false, error: { field, reason: `max_length_${max}` } };
  }
  return { ok: true, value: v };
}

/**
 * POST /events 的 400 details。先按 readJson：空正文 required，解析失败 invalid_json。
 * 其后与 trackEvents 第 26–49 行相同：对象、anon_id、ctx、1–50 条、名称、props、page、client_ts。
 * 结构合法返回 null。白名单外的事件仍由调用方回 202，这里不丢弃。
 */
function eventsValidationDetails(text: string): EventsFieldError | null {
  if (!text.trim()) return { field: 'body', reason: 'required' };
  let body: unknown;
  try {
    body = JSON.parse(text) as unknown;
  } catch {
    return { field: 'body', reason: 'invalid_json' };
  }
  const root = eventsObject(body, 'body');
  if (!root.ok) return root.error;
  const b = root.value;
  if (b.anon_id !== undefined) {
    const anon = eventsString(b.anon_id, 'anon_id', 64);
    if (!anon.ok) return anon.error;
  }
  if (b.ctx !== undefined) {
    const ctx = eventsObject(b.ctx, 'ctx');
    if (!ctx.ok) return ctx.error;
    for (const key of Object.keys(ctx.value)) {
      if (!(EVENT_CTX_KEYS as readonly string[]).includes(key)) {
        return { field: `ctx.${key}`, reason: 'unknown_field' };
      }
    }
    for (const key of EVENT_CTX_KEYS) {
      const item = eventsString(ctx.value[key], `ctx.${key}`);
      if (!item.ok) return item.error;
    }
  }
  if (!Array.isArray(b.events) || b.events.length < 1) {
    return { field: 'events', reason: 'min_items_1' };
  }
  if (b.events.length > MAX_EVENT_ITEMS) {
    return { field: 'events', reason: `max_items_${MAX_EVENT_ITEMS}` };
  }
  for (let i = 0; i < b.events.length; i++) {
    const row = eventsObject(b.events[i], `events[${i}]`);
    if (!row.ok) return row.error;
    const event = row.value;
    if (typeof event.name !== 'string' || !EVENT_NAME_RE.test(event.name)) {
      return { field: `events[${i}].name`, reason: 'pattern' };
    }
    let propsValue: Record<string, unknown> = {};
    if (event.props !== undefined) {
      const props = eventsObject(event.props, `events[${i}].props`);
      if (!props.ok) return props.error;
      propsValue = props.value;
    }
    if (new TextEncoder().encode(JSON.stringify(propsValue)).length > MAX_EVENT_PROPS_BYTES) {
      return { field: `events[${i}].props`, reason: 'max_bytes_4096' };
    }
    if (event.page !== undefined) {
      const page = eventsString(event.page, `events[${i}].page`, 100);
      if (!page.ok) return page.error;
    }
    if (event.client_ts !== undefined) {
      if (typeof event.client_ts !== 'string' || Number.isNaN(Date.parse(event.client_ts))) {
        return { field: `events[${i}].client_ts`, reason: 'date_time' };
      }
    }
  }
  return null;
}

const special: HttpHandler[] = [
  // SSE：mock=sse_interrupt 发两段 delta 后断开；mock=sse_error 推 error 事件；
  // mock=sse_circuit_open 推 AI_CIRCUIT_OPEN（不 done、不计次）；mock=sse_no_kb 无 citations
  http.post(toMsw('/conversations/:conversationId/messages'), ({ request }) => {
    const s = scenarioOf(request) as string;
    if (s === 'sse_circuit_open') {
      return new HttpResponse(sse([['error', { code: 'AI_CIRCUIT_OPEN', message: 'mock' }]]), {
        headers: { 'Content-Type': 'text/event-stream' },
      });
    }
    const events: [string, unknown][] = [
      ['delta', { text: '老己' }],
      ['delta', { text: '觉得：' }],
      ...(s === 'sse_no_kb'
        ? []
        : ([['citations', { citations: [{ entry_id: 'e1', title: '示例条目' }] }]] as [
            string,
            unknown,
          ][])),
      ['delta', { text: '这是 mock 回答。' }],
      s === 'sse_error'
        ? ['error', { code: 'AI_UPSTREAM_ERROR', message: 'mock' }]
        : [
            'done',
            { message_id: 'm1', quota_remaining: 1, no_kb_hit: s === 'sse_no_kb', warn80: true },
          ],
    ];
    return new HttpResponse(sse(events, s === 'sse_interrupt' ? 2 : undefined), {
      headers: { 'Content-Type': 'text/event-stream' },
    });
  }),
  http.post(toMsw('/search'), ({ request }) => {
    const degraded = scenarioOf(request) === ('search_degraded' as Scenario);
    return HttpResponse.json({
      ...STUB.search!,
      degraded,
      mode_used: degraded ? 'keyword' : 'hybrid',
    });
  }),
  // 岗位卡测试桩：路径与 openapi 一致。生产调用走 lib/api/prep.ts，不进这里。
  // 未结算时交给 fixtures。步骤 1、2 ok 后只改 jobprep_daily 的已用次数。
  http.get(toMsw('/quota'), () => {
    if (jobprepUsed === JOBPREP_BASE) return undefined;
    const base = STUB.getQuota;
    if (!base?.items) return undefined;
    return HttpResponse.json({
      ...base,
      items: base.items.map((row) => {
        if (row.key !== 'jobprep_daily') return row;
        const reserved = row.reserved ?? 0;
        const limit = row.limit ?? 0;
        const remaining = Math.max(0, limit - (jobprepUsed + reserved));
        return {
          ...row,
          used: jobprepUsed,
          remaining,
          warn80: stickyWarn80(jobprepUsed, limit, jobprepWarnLogged),
        };
      }),
    });
  }),
  http.get(toMsw('/job-cards'), () => {
    const items = [...cards.values()]
      .map((st) => jobCardSummary(st.card))
      .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
    return HttpResponse.json({ items, next_cursor: null });
  }),
  http.post(toMsw('/job-cards'), async ({ request }) => {
    const s = scenarioOf(request);
    // RESUME_UPLOAD_DISABLED 只用于 POST /files。该场景下建卡仍是 201。
    const id = crypto.randomUUID();
    const card = newJobCard({ id });
    cards.set(id, { card, scenario: s, ticks: 0 });
    return HttpResponse.json(card, { status: 201 });
  }),
  http.get(toMsw('/job-cards/:jobCardId'), ({ params }) => {
    const st = cards.get(String(params.jobCardId));
    if (!st) return err(404, 'NOT_FOUND');
    advance(st);
    return HttpResponse.json(st.card);
  }),
  http.post(toMsw('/job-cards/:jobCardId/breakdown'), ({ request, params }) => {
    const s = scenarioOf(request);
    const e = precheck(s);
    if (e) return e;
    // 重新生成（J25）：partial 时调本接口 = quota_regenerate；quota_exhausted 时旧预留保留、卡片保持 partial
    const card = startRun(String(params.jobCardId), s);
    if (s === 'redact_failed') markRedactFailed(card);
    return HttpResponse.json(card, { status: 202 });
  }),
  http.post(toMsw('/job-cards/:jobCardId/match'), ({ request, params }) => {
    const s = scenarioOf(request);
    const e = precheck(s);
    if (e) return e;
    const card = startRun(String(params.jobCardId), s, 'match');
    if (s === 'redact_failed') markRedactFailed(card);
    return HttpResponse.json(card, { status: 202 });
  }),
  http.post(toMsw('/job-cards/:jobCardId/retry'), ({ request, params }) => {
    const s = scenarioOf(request);
    const e = precheck(s, true);
    if (e) return e;
    const st = cards.get(String(params.jobCardId));
    // 只有 phase=awaiting_retry（步骤 2/3 失败）可以重试；running / done / failed 都是 409。
    if (!st || st.card.phase !== 'awaiting_retry') return err(409, 'STATE_CONFLICT');
    const from = st.card.step_status!.match === 'failed' ? 'match' : 'plan';
    return HttpResponse.json(startRun(st.card.id!, s, from), { status: 202 });
  }),
  http.patch(toMsw('/job-cards/:jobCardId'), async ({ params, request }) => {
    const st = cards.get(String(params.jobCardId));
    if (!st) return err(404, 'NOT_FOUND');
    const body = await readBody(request);
    for (const key of [
      'title',
      'company',
      'jd_text',
      'jd_file_id',
      'resume_file_id',
      'self_intro',
    ] as const) {
      if (key in body) st.card[key] = body[key] as never;
    }
    st.card.updated_at = now();
    return HttpResponse.json(st.card);
  }),
  http.delete(toMsw('/job-cards/:jobCardId'), ({ params }) => {
    const id = String(params.jobCardId);
    if (!cards.delete(id)) return err(404, 'NOT_FOUND');
    return new HttpResponse(null, { status: 204 });
  }),
  http.patch(toMsw('/job-cards/:jobCardId/checklist'), async ({ params, request }) => {
    const st = cards.get(String(params.jobCardId));
    if (!st) return err(404, 'NOT_FOUND');
    const body = await readBody(request);
    if (!Array.isArray(body.items)) return err(400, 'VALIDATION_ERROR', { field: 'items' });
    st.card.plan = {
      ...st.card.plan,
      checklist: body.items as NonNullable<JobCard['plan']>['checklist'],
    };
    st.card.updated_at = now();
    return HttpResponse.json(st.card);
  }),
  http.post(toMsw('/events'), async ({ request }) => {
    const text = await request.text();
    let body: unknown = null;
    try {
      if (text.trim()) body = JSON.parse(text) as unknown;
    } catch {
      body = null;
    }
    // 限流在读正文之前（route.ts）。注入的 429 不看校验，用完次数后才按 body 回 400 或 202。
    if (events429Left > 0) {
      events429Left -= 1;
      eventPosts.push({ status: 429, body });
      return err(
        429,
        'RATE_LIMITED',
        { scope: 'events' },
        {
          'Retry-After': String(eventsRetryAfter),
        },
      );
    }
    const details = eventsValidationDetails(text);
    if (details) {
      eventPosts.push({ status: 400, body });
      return err(400, 'VALIDATION_ERROR', details);
    }
    eventPosts.push({ status: 202, body });
    return new HttpResponse(null, { status: 202 });
  }),
  http.get(toMsw('/files'), ({ request }) => {
    if (new URL(request.url).searchParams.get('purpose') !== 'resume') {
      return err(400, 'VALIDATION_ERROR', { field: 'purpose', reason: 'enum' });
    }
    // 上传开关关闭仍列出。桩里没有已删、failed、pending，也不带正文。
    return HttpResponse.json({
      items: [
        { id: '00000000-0000-4000-8000-0000000000a1', filename: 'mock.pdf', created_at: now() },
      ],
    });
  }),
  http.post(toMsw('/files'), ({ request }) => {
    const s = scenarioOf(request);
    if (s === 'resume_upload_disabled') return err(403, 'RESUME_UPLOAD_DISABLED');
    return HttpResponse.json(uploadFileBody(s === 'redact_failed'), { status: 201 });
  }),
  http.get(toMsw('/ppt/projects/:projectId/download'), ({ request }) => {
    const s = scenarioOf(request);
    // 410 场景留给既有用例。默认 404：openapi 一期不实现这条废弃 GET，不返回签名 URL。
    if (s === 'ppt_file_deleted') return err(410, 'GONE', { reason: 'file_deleted' });
    if (s === 'ppt_entry_closed') return err(410, 'GONE', { reason: 'entry_closed' });
    if (s === 'ppt_link_limit') return pptLinkLimit();
    return err(404, 'NOT_FOUND');
  }),
  http.post(toMsw('/ppt/projects/:projectId/download-link'), ({ request }) => {
    const s = scenarioOf(request);
    if (s === 'ppt_file_deleted') return err(410, 'GONE', { reason: 'file_deleted' });
    if (s === 'ppt_entry_closed') return err(410, 'GONE', { reason: 'entry_closed' });
    if (s === 'ppt_link_limit') return pptLinkLimit();
    return HttpResponse.json({ url: 'https://example.invalid/mock.pptx', expires_at: now() });
  }),
  http.post(toMsw('/auth/otp'), ({ request }) => {
    const s = scenarioOf(request);
    if (s === 'not_invited') return err(403, 'NOT_INVITED');
    if (s === 'account_disabled') return err(403, 'ACCOUNT_DISABLED');
    if (s === 'too_fast') return err(429, 'RATE_LIMITED', undefined, { 'Retry-After': '120' });
    return new HttpResponse(null, { status: 204 });
  }),
  http.post(toMsw('/auth/verify'), ({ request }) => {
    if (scenarioOf(request) === 'otp_invalid')
      return err(400, 'OTP_INVALID', { remaining_attempts: 3 });
    return HttpResponse.json(STUB.verifyOtp!);
  }),
  http.post(toMsw('/spaces'), ({ request }) =>
    scenarioOf(request) === 'name_exists'
      ? err(409, 'CONFLICT_NAME_EXISTS')
      : HttpResponse.json({ id: crypto.randomUUID(), name: 'new' }, { status: 201 }),
  ),
];

/** 其余全部接口：按 openapi 自动生成的通用桩。 */
const generic: HttpHandler[] = ROUTES.map((r) =>
  http[r.method](toMsw(r.path), async ({ request }) => {
    if (
      scenarioOf(request) === 'unauthorized' &&
      !r.path.startsWith('/auth') &&
      r.path !== '/config/public' &&
      r.path !== '/health'
    )
      return err(401, 'UNAUTHORIZED');
    await delay(0);
    if (r.status === 204 || (r.status === 202 && r.operationId === 'trackEvents'))
      return new HttpResponse(null, { status: r.status });
    return HttpResponse.json(
      (STUB[r.operationId as keyof typeof STUB] ?? {}) as Record<string, never>,
      {
        status: r.status,
      },
    );
  }),
);

export const handlers: HttpHandler[] = [injector, ...special, ...generic];
