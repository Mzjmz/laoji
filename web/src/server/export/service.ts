import 'server-only';
import { HttpError, notFound, type ErrorCode } from '@/server/http/respond';
import { asObject, oneOf, uuid } from '@/server/http/validate';
import type { Ctx } from '@/server/kb/context';
import { shanghaiDate, shanghaiDayEnd } from '@/server/kb/clock';
import { trackServerEvent } from '@/server/kb/services/events';
import { ownSpace } from '@/server/kb/services/spaces';
import { collectMarkdown } from './markdown';
import type {
  ExportJob,
  ExportJobView,
  ExportPorts,
  ExportQuotaSettle,
  ExportScope,
  QuotaReservation,
} from './ports';
import { buildZip } from './zip';

const DAY_MS = 24 * 60 * 60 * 1000;
/** GET 签发的签名 URL 有效期，与任务要求的 24 小时一致。 */
export const SIGNED_URL_SEC = 24 * 60 * 60;
/**
 * 排队按 created_at、生成按 started_at，早于此时长的 GET 把任务写成 failed。
 * 0002 的预留租约是 15 分钟，0007 每 5 分钟扫一次过期预留。
 * 20 分钟盖住一轮租约再加上一轮清扫，避免租约已经释放后终态仍写成 succeeded。
 */
export const EXPORT_STALE_MS = 20 * 60 * 1000;

/** scope=space 且未提供 space_id：HTTP 422，错误码仍用 VALIDATION_ERROR。 */
class Unprocessable extends HttpError {
  constructor(message: string, details: Record<string, unknown>) {
    super('VALIDATION_ERROR' satisfies ErrorCode, message, details);
  }
  override get status(): number {
    return 422;
  }
}

type ExportRequest = { scope: ExportScope; spaceId: string | null };

function parseBody(body: unknown): ExportRequest {
  const b = asObject(body);
  const scope = oneOf(b.scope, 'scope', ['all', 'space'] as const);
  if (scope === 'all') return { scope, spaceId: null };
  if (typeof b.space_id !== 'string' || b.space_id.trim() === '') {
    throw new Unprocessable('导出单个空间时必须提供 space_id', {
      field: 'space_id',
      reason: 'required',
    });
  }
  return { scope, spaceId: uuid(b.space_id, 'space_id') };
}

async function quotaExceeded(ctx: Ctx): Promise<HttpError> {
  const limits = await ctx.repo.getQuotaLimits(ctx.userId);
  const date = shanghaiDate(ctx.clock.now());
  return new HttpError('QUOTA_EXCEEDED', '今日导出次数已用完', {
    key: 'export_daily',
    limit: limits.export_daily ?? 0,
    remaining: 0,
    reset_at: shanghaiDayEnd(date),
  });
}

/**
 * 这次成功结算的一次性 warn80。Map 在实例上，不放模块级。
 * 先写入，再把任务标成 succeeded，轮询看见成功时结果已经在。
 */
class SettleNotices {
  private readonly byJob = new Map<string, ExportQuotaSettle>();

  put(id: string, quota: ExportQuotaSettle): void {
    this.byJob.set(id, quota);
  }

  get(id: string): ExportQuotaSettle | undefined {
    return this.byJob.get(id);
  }
}

const settleNotice = new SettleNotices();

function view(job: ExportJob, url: string | null, quota?: ExportQuotaSettle): ExportJobView {
  return {
    id: job.id,
    scope: job.scope,
    status: job.status,
    download_url: url,
    expires_at: job.expires_at,
    ...(quota ? { quota_remaining: quota.remaining, warn80: quota.warn80 } : {}),
  };
}

async function releaseQuiet(ports: ExportPorts, userId: string, reservation: QuotaReservation) {
  try {
    await ports.quota.release(userId, reservation);
  } catch {
    console.error(JSON.stringify({ code: 'EXPORT_QUOTA_RELEASE_FAILED' }));
  }
}

/**
 * 附录 D：成功写 succeeded 后、失败写 failed 后各记一条。
 * props 只有 scope、entry_count、success。埋点失败不改变任务状态，也不影响配额结算或释放。
 */
async function reportExport(
  ctx: Ctx,
  scope: ExportScope,
  entryCount: number,
  success: boolean,
): Promise<void> {
  try {
    await trackServerEvent(ctx.repo, ctx.userId, 'export_md', {
      scope,
      entry_count: entryCount,
      success,
    });
  } catch {
    // 埋点失败不改变任务状态，也不影响配额结算或释放。
  }
}

export type Schedule = (task: () => Promise<void>) => void;

/** 请求返回之后执行：打包、上传、在仍为 generating 时写成 succeeded 或 failed，并结算或释放预留。 */
export async function runExport(
  ctx: Ctx,
  ports: ExportPorts,
  job: ExportJob,
  reservation: QuotaReservation,
): Promise<void> {
  const nowIso = () => ctx.clock.now().toISOString();
  let entryCount = 0;
  let charged = false;
  try {
    await ports.jobs.update(ctx.userId, job.id, { status: 'generating', started_at: nowIso() });
    const files = await collectMarkdown(ctx, job.scope, job.space_id);
    entryCount = files.length;
    const zip = buildZip(
      files.map((f) => ({ name: f.name, data: f.data })),
      ctx.clock.now(),
    );
    const path = `${ctx.userId}/${job.id}.zip`;
    await ports.storage.upload(path, zip);
    let settled: ExportQuotaSettle | null = null;
    try {
      settled = await ports.quota.settle(ctx.userId, reservation);
      charged = true;
    } catch {
      console.error(JSON.stringify({ code: 'EXPORT_QUOTA_SETTLE_FAILED' }));
    }
    if (settled) settleNotice.put(job.id, settled);
    const expires = new Date(ctx.clock.now().getTime() + DAY_MS).toISOString();
    const wrote = await ports.jobs.transition(ctx.userId, job.id, ['generating'], {
      status: 'succeeded',
      storage_path: path,
      error: null,
      finished_at: nowIso(),
      expires_at: expires,
    });
    if (!wrote) {
      console.error(JSON.stringify({ code: 'EXPORT_JOB_STALE' }));
    } else {
      await reportExport(ctx, job.scope, entryCount, true);
    }
  } catch {
    try {
      await ports.jobs.transition(ctx.userId, job.id, ['generating'], {
        status: 'failed',
        error: 'export_failed',
        finished_at: nowIso(),
      });
    } catch {
      console.error(JSON.stringify({ code: 'EXPORT_JOB_FAIL_WRITE' }));
    }
    await reportExport(ctx, job.scope, entryCount, false);
    if (!charged) await releaseQuiet(ports, ctx.userId, reservation);
  }
}

/**
 * 先校验（他人空间 404，scope=space 缺 space_id 为 422）。
 * 范围内没有未删除条目时 422 EXPORT_EMPTY，不预留、不建任务、不上传。
 * 否则预留 export_daily，写入 queued 任务后立刻返回。打包放在 schedule。
 */
export async function createExport(
  ctx: Ctx,
  body: unknown,
  schedule: Schedule,
  ports: ExportPorts,
): Promise<ExportJobView> {
  const req = parseBody(body);
  if (req.scope === 'space' && req.spaceId) await ownSpace(ctx, req.spaceId);
  const count = await ctx.repo.countEntries(
    ctx.userId,
    req.scope === 'space' && req.spaceId ? { spaceId: req.spaceId } : {},
  );
  if (count === 0) throw new HttpError('EXPORT_EMPTY', '还没有可导出的条目');
  const reservation = await ports.quota.reserve(ctx.userId, crypto.randomUUID());
  if (!reservation) throw await quotaExceeded(ctx);
  const id = crypto.randomUUID();
  let job: ExportJob;
  try {
    job = await ports.jobs.insert({
      id,
      user_id: ctx.userId,
      scope: req.scope,
      space_id: req.spaceId,
      created_at: ctx.clock.now().toISOString(),
    });
  } catch (e) {
    await releaseQuiet(ports, ctx.userId, reservation);
    throw e;
  }
  try {
    schedule(() => runExport(ctx, ports, job, reservation));
  } catch (e) {
    try {
      await ports.jobs.update(ctx.userId, id, {
        status: 'failed',
        error: 'export_failed',
        finished_at: ctx.clock.now().toISOString(),
      });
    } catch {
      console.error(JSON.stringify({ code: 'EXPORT_JOB_FAIL_WRITE' }));
    }
    await releaseQuiet(ports, ctx.userId, reservation);
    throw e;
  }
  return view(job, null);
}

function staleAnchor(job: ExportJob): string | null {
  if (job.status === 'queued') return job.created_at;
  if (job.status === 'generating') return job.started_at;
  return null;
}

/** 排队或生成超过 EXPORT_STALE_MS。比较用同一时刻，边界不算过期。 */
function isStale(job: ExportJob, nowMs: number): boolean {
  const anchor = staleAnchor(job);
  if (!anchor) return false;
  const at = Date.parse(anchor);
  if (Number.isNaN(at)) return false;
  return nowMs - at > EXPORT_STALE_MS;
}

/**
 * 只读当前用户的任务。过期的排队或生成先条件写成 failed。
 * 只有这次 transition 返回 true 才记一条 export_md（scope、entry_count 0、success false）。
 * 埋点失败不改变响应。再读一次。过了 expires_at 返回 410；succeeded 时现签 24 小时 URL。
 */
export async function getExport(
  ctx: Ctx,
  rawId: string,
  ports: ExportPorts,
): Promise<ExportJobView> {
  const id = uuid(rawId, 'exportId');
  let job = await ports.jobs.get(ctx.userId, id);
  if (!job) throw notFound();
  const now = ctx.clock.now();
  if (isStale(job, now.getTime())) {
    const cutoff = new Date(now.getTime() - EXPORT_STALE_MS).toISOString();
    const wrote = await ports.jobs.transition(
      ctx.userId,
      job.id,
      ['queued', 'generating'],
      { status: 'failed', error: 'export_failed', finished_at: now.toISOString() },
      cutoff,
    );
    if (wrote) await reportExport(ctx, job.scope, 0, false);
    const again = await ports.jobs.get(ctx.userId, id);
    if (!again) throw notFound();
    job = again;
  }
  if (job.expires_at && now.getTime() >= Date.parse(job.expires_at)) {
    throw new HttpError('GONE', '导出已过期，请重新导出', { reason: 'expired' });
  }
  const url =
    job.status === 'succeeded' && job.storage_path
      ? await ports.storage.signedUrl(job.storage_path, SIGNED_URL_SEC)
      : null;
  const quota = job.status === 'succeeded' ? settleNotice.get(job.id) : undefined;
  return view(job, url, quota);
}
