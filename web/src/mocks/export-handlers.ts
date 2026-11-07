/**
 * 设置页导出的浏览器 MSW。挂在 allHandlers 里，盖住 generated 的空桩。
 * 场景只看 x-mock-scenario 或 ?mock=：export_quota、export_expired、export_pack、export_empty、export_empty_post。
 * export_empty 在 GET /entries 上返回空列表，让设置页走空态。
 * POST /exports 另外对齐服务端：scope=space 缺 space_id 是 422；未知空间是 404；范围内没有未删除条目是 422 EXPORT_EMPTY，不建任务。
 * export_empty 与 export_empty_post 让这次 POST 也返回 422 EXPORT_EMPTY，即使列表里还有条目。
 * 其它场景返回 undefined，交给后面的 handler。不改业务请求。
 * export_pack 的下载是 zip：空间/分类/标题.md，YAML front matter。
 * GET /quota 只在带 x-client-now 时按上海日界回答；否则仍交给后面的 handler。
 */
import { http, HttpResponse, type HttpHandler } from 'msw';
import { shanghaiQuotaDay } from '@/lib/shanghai-day';
import { shouldLogWarn80, stickyWarn80 } from '@/lib/quota-warn';
import { mockKnowledge } from './fe-b-knowledge';
import { MOCK_BASE, err } from './utils';

const DOWNLOAD_PATH = '/export.md';
const OURS = new Set(['', 'ok', 'export_quota', 'export_expired', 'export_pack']);
/** 这两个场景只改 POST：即使范围内还有条目，也按空库拒绝，不建任务。 */
const POST_EMPTY = new Set(['export_empty', 'export_empty_post']);
/** 附录 E 的上海日界。page.clock 跨过这一刻时已用归零。 */
const SHANGHAI_RESET_MS = Date.parse('2026-10-23T16:00:00.000Z');
const ILLEGAL = /[\\/:*?"<>|\u0000-\u001f\u007f]/g;

const QUOTA_LIMIT = {
  qa_daily: 50,
  organize_daily: 30,
  jobprep_daily: 10,
  questions_daily: 5,
  ppt_daily: 3,
  export_daily: 5,
} as const;

interface Job {
  id: string;
  scope: 'all' | 'space';
  spaceId: string | null;
  scenario: string;
  createdAt: number;
  polls: number;
  lastPollAt: number;
  /** 这次成功结算的一次性结果。重复轮询不再记 used。 */
  quota?: { remaining: number; warn80: boolean };
}

/** 上海日 → 已成功结算的 export_daily。预留不进这里。warned 表示当天已经记过一次。 */
const exportDays = new Map<string, { used: number; warned: boolean }>();
/**
 * x-ppt-quota=export 的起点。上限 5，80% 线是 floor(5*0.8)=4。
 * 先记 3 次成功，下一次成功才是第 4 次。ppt 额度卡和这里读同一份。
 */
const EXPORT_ARM_USED = 3;

export function readExportLedger(day = shanghaiQuotaDay()): { used: number; warned: boolean } {
  const row = exportDays.get(day);
  return row ? { used: row.used, warned: row.warned } : { used: 0, warned: false };
}

/** 把当天已用抬到起点。已经不低于起点时不改，也不记 warn80。 */
export function primeExportArm(day = shanghaiQuotaDay()): { used: number; warned: boolean } {
  const row = exportDays.get(day) ?? { used: 0, warned: false };
  if (row.used < EXPORT_ARM_USED) row.used = EXPORT_ARM_USED;
  exportDays.set(day, row);
  return { used: row.used, warned: row.warned };
}

type PackFile = { name: string; text: string };

const jobs = new Map<string, Job>();

export function resetExportMock() {
  jobs.clear();
  exportDays.clear();
}

/** 校验失败的 POST 不得留下任务。测试用来核对这一点。 */
export function exportMockJobCount(): number {
  return jobs.size;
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
  const quota = status === 'succeeded' ? job.quota : undefined;
  return {
    id: job.id,
    scope: job.scope,
    status,
    download_url: download,
    expires_at:
      status === 'succeeded' ? new Date(job.createdAt + 24 * 60 * 60 * 1000).toISOString() : null,
    ...(quota ? { quota_remaining: quota.remaining, warn80: quota.warn80 } : {}),
  };
}

/**
 * 成功才结算 used。达线时 warn80 只对这一次为 true。同一任务再轮询不另记。
 * armExport 时先把当天已用抬到起点，再记这一次，和 ppt 额度卡同一份账。
 */
function settleExport(job: Job, now: number, armExport: boolean) {
  if (job.quota) return;
  const day = shanghaiQuotaDay(new Date(now));
  if (armExport) primeExportArm(day);
  const row = exportDays.get(day) ?? { used: 0, warned: false };
  row.used += 1;
  const limit = QUOTA_LIMIT.export_daily;
  const warn80 = shouldLogWarn80(row.used, limit, row.warned);
  if (warn80) row.warned = true;
  exportDays.set(day, row);
  job.quota = { remaining: Math.max(0, limit - row.used), warn80 };
}

function downloadFor(job: Job): string {
  if (job.scenario === 'export_pack') return `/api/v1/exports/${job.id}/file`;
  return DOWNLOAD_PATH;
}

/** 第一次轮询是 generating。约 1 秒后的下一次才是 succeeded，页面能停在进行中。 */
function view(
  job: Job,
  now: number,
  armExport = false,
): { status: 'generating' | 'succeeded'; download: string | null } {
  const burst = job.polls > 0 && now - job.lastPollAt < 350;
  if (!burst) {
    job.polls += 1;
    job.lastPollAt = now;
  }
  const ready = job.polls >= 2 && now - job.createdAt >= 800;
  if (!ready) return { status: 'generating', download: null };
  settleExport(job, now, armExport);
  return { status: 'succeeded', download: downloadFor(job) };
}

function segment(name: string): string {
  const cleaned = name.replace(ILLEGAL, '_').replace(/^[\s.]+|[\s.]+$/g, '');
  const base = cleaned.length > 0 ? cleaned : 'untitled';
  return base.slice(0, 80);
}

function allocate(used: Set<string>, base: string): string {
  const taken = (name: string) => used.has(name.toLowerCase());
  let name = base;
  if (taken(name)) {
    let n = 2;
    while (taken(`${base}(${n})`)) n += 1;
    name = `${base}(${n})`;
  }
  used.add(name.toLowerCase());
  return name;
}

function frontMatter(entry: {
  id?: string;
  tags?: string[];
  difficulty?: string | null;
  source_type?: string;
  created_at?: string;
  updated_at?: string;
}): string {
  const fields: Array<[string, string | readonly string[] | null | undefined]> = [
    ['id', entry.id],
    ['tags', entry.tags ?? []],
    ['difficulty', entry.difficulty ?? null],
    ['source', entry.source_type],
    ['created_at', entry.created_at],
    ['updated_at', entry.updated_at],
  ];
  const lines = ['---'];
  for (const [key, value] of fields) {
    if (value == null || value === '') continue;
    lines.push(`${key}: ${JSON.stringify(value)}`);
  }
  lines.push('---', '');
  return lines.join('\n');
}

function renderEntry(
  entry: {
    title?: string;
    question?: string;
    key_points?: string[];
    content_md?: string;
  },
  spaceName: string,
  categoryName: string,
): string {
  const lines = [
    `# ${entry.title ?? ''}`,
    '',
    `- 空间：${spaceName}`,
    `- 分类：${categoryName}`,
    '',
    '## 问题',
    '',
    entry.question ?? '',
    '',
    '## 要点',
    '',
  ];
  for (const point of entry.key_points ?? []) lines.push(`- ${point}`);
  lines.push('', '## 正文', '', entry.content_md ?? '', '');
  return lines.join('\n');
}

/** 路径与服务端 collectMarkdown 同一规则：{空间}/{分类}/{标题}.md，标题里的 / 变成 _。 */
function packMarkdown(scope: 'all' | 'space', spaceId: string | null): PackFile[] {
  const { spaces, categories, entries } = mockKnowledge.state;
  const spaceById = new Map(
    spaces.flatMap((space) => (space.id ? [[space.id, space] as const] : [])),
  );
  const catById = new Map(categories.flatMap((cat) => (cat.id ? [[cat.id, cat] as const] : [])));
  const loaded = entries.flatMap((entry) => {
    if (entry.deleted || !entry.space_id) return [];
    const space = spaceById.get(entry.space_id);
    if (!space?.id) return [];
    if (scope === 'space' && space.id !== spaceId) return [];
    const cat = entry.category_id ? catById.get(entry.category_id) : undefined;
    return [
      {
        entry,
        spaceId: space.id,
        spaceName: space.name ?? 'untitled',
        categoryId: cat?.id ?? null,
        categoryName: cat?.name ?? '未分类',
      },
    ];
  });

  const spaceRows = [...new Map(loaded.map((item) => [item.spaceId, item])).values()].sort((a, b) =>
    a.spaceId.localeCompare(b.spaceId),
  );
  const spaceUsed = new Set<string>();
  const spaceDir = new Map<string, string>();
  for (const item of spaceRows)
    spaceDir.set(item.spaceId, allocate(spaceUsed, segment(item.spaceName)));

  const catDir = new Map<string, string>();
  for (const space of spaceRows) {
    const cats = [
      ...new Map(
        loaded.flatMap((item) =>
          item.spaceId === space.spaceId && item.categoryId
            ? [[item.categoryId, item.categoryName] as const]
            : [],
        ),
      ).entries(),
    ].sort((a, b) => a[0].localeCompare(b[0]));
    const used = new Set<string>();
    for (const [id, name] of cats) catDir.set(id, allocate(used, segment(name)));
  }

  const groups = new Map<string, typeof loaded>();
  for (const item of loaded) {
    const spaceSeg = spaceDir.get(item.spaceId) ?? segment(item.spaceName);
    const catSeg = item.categoryId ? catDir.get(item.categoryId) : undefined;
    const parent = catSeg ? `${spaceSeg}/${catSeg}` : spaceSeg;
    const group = groups.get(parent) ?? [];
    group.push(item);
    groups.set(parent, group);
  }

  const files: PackFile[] = [];
  for (const [parent, group] of groups) {
    group.sort(
      (a, b) =>
        (a.entry.created_at ?? '').localeCompare(b.entry.created_at ?? '') ||
        (a.entry.id ?? '').localeCompare(b.entry.id ?? ''),
    );
    const used = new Set<string>();
    for (const item of group) {
      files.push({
        name: `${parent}/${allocate(used, segment(item.entry.title ?? ''))}.md`,
        text: frontMatter(item.entry) + renderEntry(item.entry, item.spaceName, item.categoryName),
      });
    }
  }
  return files;
}

function u16(n: number): Uint8Array {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setUint16(0, n & 0xffff, true);
  return b;
}

function u32(n: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n >>> 0, true);
  return b;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const len = parts.reduce((n, part) => n + part.length, 0);
  const out = new Uint8Array(len);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i += 1) {
    c ^= data[i];
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}

/** method 0 的最小 ZIP。浏览器里不引用 node:zlib。 */
function buildZip(files: readonly { name: string; data: Uint8Array }[]): Uint8Array {
  const enc = new TextEncoder();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const file of files) {
    const name = enc.encode(file.name);
    const raw = file.data;
    const sum = crc32(raw);
    const local = concat([
      u32(0x04034b50),
      u16(20),
      u16(0x0800),
      u16(0),
      u16(0),
      u16(0),
      u32(sum),
      u32(raw.length),
      u32(raw.length),
      u16(name.length),
      u16(0),
      name,
      raw,
    ]);
    locals.push(local);
    centrals.push(
      concat([
        u32(0x02014b50),
        u16(20),
        u16(20),
        u16(0x0800),
        u16(0),
        u16(0),
        u16(0),
        u32(sum),
        u32(raw.length),
        u32(raw.length),
        u16(name.length),
        u16(0),
        u16(0),
        u16(0),
        u16(0),
        u32(0),
        u32(offset),
        name,
      ]),
    );
    offset += local.length;
  }
  const central = concat(centrals);
  const eocd = concat([
    u32(0x06054b50),
    u16(0),
    u16(0),
    u16(files.length),
    u16(files.length),
    u32(central.length),
    u32(offset),
    u16(0),
  ]);
  return concat([...locals, central, eocd]);
}

function zipResponse(files: PackFile[]) {
  const enc = new TextEncoder();
  const zip = buildZip(files.map((file) => ({ name: file.name, data: enc.encode(file.text) })));
  const body = new ArrayBuffer(zip.byteLength);
  new Uint8Array(body).set(zip);
  return new HttpResponse(body, {
    status: 200,
    headers: {
      'content-type': 'application/zip',
      'content-disposition': 'attachment; filename="export.zip"',
      'x-export-manifest': encodeURIComponent(JSON.stringify(files.map((file) => file.name))),
    },
  });
}

function ownsSpace(spaceId: string): boolean {
  return mockKnowledge.state.spaces.some((space) => space.id === spaceId);
}

/** 与 countEntries 一样，软删条目不计入。scope=all 忽略 space_id。 */
function countAlive(scope: 'all' | 'space', spaceId: string): number {
  return mockKnowledge.state.entries.filter((entry) => {
    if (entry.deleted) return false;
    return scope === 'all' || entry.space_id === spaceId;
  }).length;
}

/**
 * 顺序与 createExport 相同：先缺 space_id，再他人空间，再空库。
 * 拒绝时不写入 jobs。
 */
function rejectExport(body: Record<string, unknown>, scenario: string) {
  const scope = body.scope === 'space' ? 'space' : 'all';
  const raw = typeof body.space_id === 'string' ? body.space_id : '';
  if (scope === 'space' && raw.trim() === '') {
    return err(422, 'VALIDATION_ERROR', { field: 'space_id', reason: 'required' });
  }
  if (scope === 'space' && !ownsSpace(raw)) return err(404, 'NOT_FOUND');
  if (POST_EMPTY.has(scenario) || countAlive(scope, raw) === 0) return err(422, 'EXPORT_EMPTY');
  return undefined;
}

/** 页面 Date.now() 经 x-client-now 进来。服务工作线程的时钟不跟 page.clock 走。 */
function quotaByClientNow(request: Request) {
  const raw = request.headers.get('x-client-now');
  if (!raw) return undefined;
  const now = Number(raw);
  if (!Number.isFinite(now)) return undefined;
  const after = now >= SHANGHAI_RESET_MS;
  const used = after ? 0 : 3;
  const reserved = after ? 0 : 1;
  const day = shanghaiQuotaDay(new Date(now));
  const ledger = exportDays.get(day);
  const items = (Object.keys(QUOTA_LIMIT) as (keyof typeof QUOTA_LIMIT)[]).map((key) => {
    const limit = QUOTA_LIMIT[key];
    const settled = key === 'export_daily' && ledger ? ledger : null;
    const rowUsed = settled ? settled.used : used;
    const rowReserved = settled ? 0 : reserved;
    return {
      key,
      used: rowUsed,
      reserved: rowReserved,
      limit,
      remaining: Math.max(0, limit - (rowUsed + rowReserved)),
      warn80: stickyWarn80(rowUsed, limit, settled?.warned === true),
    };
  });
  return HttpResponse.json({
    date: shanghaiQuotaDay(new Date(now)),
    reset_at: '2026-10-23T16:00:00.000Z',
    items,
  });
}

export const exportHandlers: HttpHandler[] = [
  http.get(`${MOCK_BASE}/entries`, ({ request }) => {
    if (scenarioOf(request) !== 'export_empty') return undefined;
    return HttpResponse.json({ items: [], next_cursor: null });
  }),
  http.get(`${MOCK_BASE}/quota`, ({ request }) => quotaByClientNow(request)),
  http.post(`${MOCK_BASE}/exports`, async ({ request }) => {
    const scenario = scenarioOf(request);
    if (!OURS.has(scenario) && !POST_EMPTY.has(scenario)) return undefined;
    if (scenario === 'export_quota') return quota();
    const body = await readJson(request);
    const rejected = rejectExport(body, scenario);
    if (rejected) return rejected;
    const id = crypto.randomUUID();
    const job: Job = {
      id,
      scope: body.scope === 'space' ? 'space' : 'all',
      spaceId: typeof body.space_id === 'string' ? body.space_id : null,
      scenario,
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
  http.get(`${MOCK_BASE}/exports/:exportId/file`, ({ params }) => {
    const job = jobs.get(String(params.exportId));
    if (!job || job.scenario !== 'export_pack') return err(404, 'NOT_FOUND');
    return zipResponse(packMarkdown(job.scope, job.spaceId));
  }),
  http.get(`${MOCK_BASE}/exports/:exportId`, ({ request, params }) => {
    const scenario = scenarioOf(request);
    if (!OURS.has(scenario)) return undefined;
    if (scenario === 'export_quota') return quota();
    if (scenario === 'export_expired') return err(410, 'GONE', { reason: 'expired' });
    const job = jobs.get(String(params.exportId));
    if (!job) return err(404, 'NOT_FOUND');
    const next = view(job, Date.now(), request.headers.get('x-ppt-quota') === 'export');
    return HttpResponse.json(jobBody(job, next.status, next.download), {
      headers: { 'x-export-status': next.status },
    });
  }),
];
