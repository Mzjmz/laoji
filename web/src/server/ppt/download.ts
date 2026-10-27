import 'server-only';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { shanghaiDate } from '@/server/kb/clock';
import type { Ctx } from '@/server/kb/context';
import { trackServerEvent } from '@/server/kb/services/events';
import { HttpError, notFound } from '@/server/http/respond';
import { uuid } from '@/server/http/validate';

/** 现签链接有效期（秒）。不落库。 */
export const PPT_LINK_TTL_SEC = 10 * 60;
/** 每文件每天重签上限，与 ppt_project.link_reissue_count 的 0–10 检查一致。 */
export const PPT_LINK_REISSUE_DAILY = 10;

const SIGN_URL = 'https://files.local/ppt';

export type PptDownloadStatus = 'draft' | 'queued' | 'generating' | 'succeeded' | 'failed';

export interface PptDownloadRow {
  id: string;
  userId: string;
  status: PptDownloadStatus;
  fileKey: string | null;
  filePresent: boolean;
  fileExpiresAt: string | null;
  downloadUrlExpiresAt: string | null;
  linkReissueDate: string | null;
  linkReissueCount: number;
}

/** 本层内存账本。生成成功后由 PPT 项目层写入；本层只读并更新重签计数。 */
export class PptDownloadDb {
  rows = new Map<string, PptDownloadRow>();
}

let current: PptDownloadDb | null = null;

export function setPptDownloadDb(db: PptDownloadDb | null): void {
  current = db;
}

export function pptDownloadDb(): PptDownloadDb {
  return (current ??= new PptDownloadDb());
}

/** 生成成功后由项目层写入。形状与 reissuePptDownloadLink 读取的行一致。 */
export function savePptDownloadRow(row: PptDownloadRow): void {
  pptDownloadDb().rows.set(row.id, row);
}

const COPY = {
  entry_closed: '下载入口已关闭（生成超过 7 天），请重新生成',
  file_deleted: '文件已被清理，请重新生成',
  limit: '今天这个文件的下载次数已用完（每天 10 次），明天再来下载吧，不扣生成次数。',
} as const;

export interface SignedPptLink {
  url: string;
  expires_at: string;
}

function gone(reason: 'entry_closed' | 'file_deleted'): HttpError {
  return new HttpError('GONE', COPY[reason], { reason });
}

/** 超过入口（生成 +7 天，且不晚于 file_expires_at）一律 entry_closed，即使文件已删。 */
function entryClosed(row: PptDownloadRow, nowMs: number): boolean {
  const entry = row.downloadUrlExpiresAt ? Date.parse(row.downloadUrlExpiresAt) : Number.NaN;
  if (!Number.isFinite(entry) || nowMs >= entry) return true;
  const file = row.fileExpiresAt ? Date.parse(row.fileExpiresAt) : Number.NaN;
  return Number.isFinite(file) && nowMs >= file;
}

export function signPptDownloadUrl(fileKey: string, now: Date, secret: string): SignedPptLink {
  const exp = now.getTime() + PPT_LINK_TTL_SEC * 1000;
  const sig = createHmac('sha256', secret).update(`${fileKey}\n${exp}`).digest('base64url');
  const url = new URL(SIGN_URL);
  url.searchParams.set('key', fileKey);
  url.searchParams.set('exp', String(exp));
  url.searchParams.set('sig', sig);
  return { url: url.toString(), expires_at: new Date(exp).toISOString() };
}

/** 过期或签名不符则拒绝。10 分钟链接用同一规则判断，不提供长期链接。 */
export function acceptPptDownloadUrl(url: string, now: Date, secret: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const key = parsed.searchParams.get('key');
  const expRaw = parsed.searchParams.get('exp');
  const sig = parsed.searchParams.get('sig');
  if (!key || !expRaw || !sig || !/^\d+$/.test(expRaw)) return false;
  const exp = Number(expRaw);
  if (now.getTime() >= exp) return false;
  const expected = createHmac('sha256', secret).update(`${key}\n${exp}`).digest('base64url');
  const left = Buffer.from(sig);
  const right = Buffer.from(expected);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

async function report(ctx: Ctx, result: 'ok' | 'limit' | 'expired'): Promise<void> {
  await trackServerEvent(ctx.repo, ctx.userId, 'ppt_download_link', { result });
}

export async function reissuePptDownloadLink(
  ctx: Ctx,
  db: PptDownloadDb,
  projectId: string,
  secret: string,
  limit = PPT_LINK_REISSUE_DAILY,
): Promise<SignedPptLink> {
  if (!secret) throw new HttpError('INTERNAL_ERROR', '服务暂时不可用，请稍后再试');
  const row = db.rows.get(uuid(projectId, 'projectId'));
  if (!row || row.userId !== ctx.userId) throw notFound();
  if (row.status !== 'succeeded') throw new HttpError('STATE_CONFLICT', '出了点问题，请稍后再试');
  const now = ctx.clock.now();
  if (entryClosed(row, now.getTime())) {
    await report(ctx, 'expired');
    throw gone('entry_closed');
  }
  if (!row.filePresent || !row.fileKey) {
    await report(ctx, 'expired');
    throw gone('file_deleted');
  }
  const day = shanghaiDate(now);
  const used = row.linkReissueDate === day ? row.linkReissueCount : 0;
  if (used >= limit) {
    await report(ctx, 'limit');
    throw new HttpError('QUOTA_EXCEEDED', COPY.limit, { key: 'ppt_link_reissue' });
  }
  row.linkReissueDate = day;
  row.linkReissueCount = used + 1;
  const signed = signPptDownloadUrl(row.fileKey, now, secret);
  await report(ctx, 'ok');
  return signed;
}
