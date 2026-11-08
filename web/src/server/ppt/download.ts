import 'server-only';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { shanghaiDate } from '@/server/kb/clock';
import type { Ctx } from '@/server/kb/context';
import { trackServerEvent } from '@/server/kb/services/events';
import { HttpError, notFound } from '@/server/http/respond';
import { uuid } from '@/server/http/validate';
import type { Env } from '@/server/testConfig/env';

/** 现签链接有效期（秒）。不落库。 */
export const PPT_LINK_TTL_SEC = 10 * 60;
/** 每文件每天重签上限，与 ppt_project.link_reissue_count 的 0–10 检查一致。 */
export const PPT_LINK_REISSUE_DAILY = 10;

/** @deprecated 仅测试 HMAC。生产路径不得返回这个域名。 */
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

let injectedClient: unknown = null;

export function setPptDownloadClient(client: unknown): void {
  injectedClient = client;
}

export function pptDownloadClient(): unknown {
  return injectedClient;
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

export type PptDownloadSigner = (fileKey: string, expiresIn: number) => Promise<string>;

export class PptStorageObjectMissingError extends Error {}

type SignResult = { data: { signedUrl: string } | null; error: { message?: string } | null };

export interface PptStorageClient {
  storage: {
    from(bucket: string): {
      createSignedUrl(path: string, expiresIn: number): Promise<SignResult>;
    };
  };
}

function signFailed(): never {
  console.error(JSON.stringify({ code: 'INTERNAL_ERROR', op: 'ppt_sign' }));
  throw new HttpError('INTERNAL_ERROR', '服务暂时不可用，请稍后再试');
}

function allowedDownloadUrl(url: string, serviceKey: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
  if (parsed.hostname.toLowerCase() === 'files.local' || url.includes('files.local')) return false;
  if (serviceKey && url.includes(serviceKey)) return false;
  return true;
}

export function createPptStorageSigner(
  client: PptStorageClient,
  env: Env = process.env,
): PptDownloadSigner {
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY ?? '';
  return async (fileKey, expiresIn) => {
    let signed: SignResult;
    try {
      signed = await client.storage.from('ppt').createSignedUrl(fileKey, expiresIn);
    } catch {
      signFailed();
    }
    if (signed.error) {
      if (/object not found/i.test(signed.error.message ?? '')) {
        throw new PptStorageObjectMissingError();
      }
      signFailed();
    }
    const url = signed.data?.signedUrl ?? '';
    if (!allowedDownloadUrl(url, serviceKey)) signFailed();
    return url;
  };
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

/** @deprecated 仅测试。生产下载不走 files.local HMAC。 */
export function signPptDownloadUrl(fileKey: string, now: Date, secret: string): SignedPptLink {
  const exp = now.getTime() + PPT_LINK_TTL_SEC * 1000;
  const sig = createHmac('sha256', secret).update(`${fileKey}\n${exp}`).digest('base64url');
  const url = new URL(SIGN_URL);
  url.searchParams.set('key', fileKey);
  url.searchParams.set('exp', String(exp));
  url.searchParams.set('sig', sig);
  return { url: url.toString(), expires_at: new Date(exp).toISOString() };
}

/** @deprecated 仅测试。生产没有调用方。 */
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

/** 行不存在或不属于当前用户时 404。缺配置必须在这之后才返回 500。 */
export function requireOwnedPptDownload(
  db: PptDownloadDb,
  userId: string,
  projectId: string,
): PptDownloadRow {
  const row = db.rows.get(uuid(projectId, 'projectId'));
  if (!row || row.userId !== userId) throw notFound();
  return row;
}

export async function reissuePptDownloadLink(
  ctx: Ctx,
  db: PptDownloadDb,
  projectId: string,
  secretOrSigner: string | PptDownloadSigner,
  limit = PPT_LINK_REISSUE_DAILY,
  persist?: (row: PptDownloadRow) => Promise<void>,
): Promise<SignedPptLink> {
  const row = requireOwnedPptDownload(db, ctx.userId, projectId);
  if (typeof secretOrSigner === 'string' && !secretOrSigner) {
    throw new HttpError('INTERNAL_ERROR', '服务暂时不可用，请稍后再试');
  }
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
  const fileKey = row.fileKey;
  const signer: PptDownloadSigner =
    typeof secretOrSigner === 'function'
      ? secretOrSigner
      : async (key) => signPptDownloadUrl(key, now, secretOrSigner).url;
  let url: string;
  try {
    url = await signer(fileKey, PPT_LINK_TTL_SEC);
  } catch (err) {
    if (err instanceof PptStorageObjectMissingError) {
      await report(ctx, 'expired');
      throw gone('file_deleted');
    }
    throw err;
  }
  row.linkReissueDate = day;
  row.linkReissueCount = used + 1;
  if (persist) await persist(row);
  await report(ctx, 'ok');
  return {
    url,
    expires_at: new Date(now.getTime() + PPT_LINK_TTL_SEC * 1000).toISOString(),
  };
}
