import 'server-only';
import { HttpError, invalid, json, notFound } from '@/server/http/respond';
import { isUuid } from '@/server/http/validate';
import { getDeps, requireUser } from '@/server/kb/context';
import { supabaseAvatarRecords } from './files';
import {
  AVATAR_MAX_BYTES,
  isAvatarObjectPath,
  type AvatarRecords,
  type AvatarStorage,
  type AvatarSubject,
} from './port';
import { supabaseAvatarStorage } from './storage';

const JPEG_SIG = [0xff, 0xd8, 0xff] as const;
const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
/** multipart 头开销。超过则不再解析正文。 */
const BODY_SLACK = 64 * 1024;

let current: AvatarStorage | null = null;
let recordsCurrent: AvatarRecords | null = null;

export function setAvatarStorage(storage: AvatarStorage | null): void {
  current = storage;
}

export function getAvatarStorage(): AvatarStorage {
  if (current) return current;
  return supabaseAvatarStorage();
}

export function setAvatarRecords(records: AvatarRecords | null): void {
  recordsCurrent = records;
}

export function getAvatarRecords(): AvatarRecords {
  if (recordsCurrent) return recordsCurrent;
  return supabaseAvatarRecords();
}

function tooLarge(): HttpError {
  return new HttpError('PAYLOAD_TOO_LARGE', '头像不能超过 2MB', {
    field: 'file',
    reason: 'too_large',
  });
}

function badType(): HttpError {
  return new HttpError('UNSUPPORTED_FILE_TYPE', '只支持 jpg 或 png', {
    field: 'file',
    reason: 'unsupported_type',
  });
}

function unavailable(op: string): HttpError {
  console.error(JSON.stringify({ code: 'INTERNAL_ERROR', op }));
  return new HttpError('INTERNAL_ERROR', '服务暂时不可用，请稍后再试');
}

function mediaType(raw: string): string {
  return raw.split(';')[0]?.trim().toLowerCase() ?? '';
}

function hasPrefix(bytes: Uint8Array, sig: readonly number[]): boolean {
  if (bytes.length < sig.length) return false;
  for (let i = 0; i < sig.length; i++) if (bytes[i] !== sig[i]) return false;
  return true;
}

/** MIME 与文件头必须一致。image/jpg 视为 jpeg。不信客户端文件名。 */
function sniff(
  mime: string,
  bytes: Uint8Array,
): { contentType: 'image/jpeg' | 'image/png'; ext: 'jpg' | 'png' } | null {
  const type = mediaType(mime);
  if ((type === 'image/jpeg' || type === 'image/jpg') && hasPrefix(bytes, JPEG_SIG)) {
    return { contentType: 'image/jpeg', ext: 'jpg' };
  }
  if (type === 'image/png' && hasPrefix(bytes, PNG_SIG)) {
    return { contentType: 'image/png', ext: 'png' };
  }
  return null;
}

function ownsPath(userId: string, path: string): boolean {
  return path.startsWith(`${userId}/`) && isAvatarObjectPath(path);
}

function fileIdFrom(ref: AvatarSubject): { fileId: string | null; ownerId?: string } {
  if (typeof ref === 'string') return { fileId: isUuid(ref) ? ref : null };
  if (!ref || typeof ref !== 'object') return { fileId: null };
  const id = ref.avatar_file_id;
  return {
    fileId: typeof id === 'string' && isUuid(id) ? id : null,
    ownerId: ref.id,
  };
}

async function readAvatar(req: Request): Promise<{
  bytes: Uint8Array;
  contentType: 'image/jpeg' | 'image/png';
  ext: 'jpg' | 'png';
}> {
  const declared = req.headers.get('content-length');
  if (declared !== null) {
    const n = Number(declared);
    if (!Number.isFinite(n) || n < 0) throw invalid('file', 'required');
    if (n > AVATAR_MAX_BYTES + BODY_SLACK) throw tooLarge();
  }
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    throw invalid('file', 'required');
  }
  const value = form.get('file');
  if (!(value instanceof File)) throw invalid('file', 'required');
  if (value.size > AVATAR_MAX_BYTES) throw tooLarge();
  const bytes = new Uint8Array(await value.arrayBuffer());
  if (bytes.byteLength > AVATAR_MAX_BYTES) throw tooLarge();
  const kind = sniff(value.type, bytes);
  if (!kind) throw badType();
  return { bytes, contentType: kind.contentType, ext: kind.ext };
}

/** 删对象失败只记操作名。绑定或清空已经落库时，这次失败不向外抛。 */
async function discard(path: string): Promise<void> {
  try {
    await getAvatarStorage().remove(path);
  } catch {
    console.error(JSON.stringify({ code: 'INTERNAL_ERROR', op: 'avatar_cleanup' }));
  }
}

/** 绑定或清空成功之后：软删旧行，再尽力删 avatars 对象。他人的行不碰。 */
async function retirePrevious(userId: string, fileId: string): Promise<void> {
  const records = getAvatarRecords();
  const old = await records.findById(fileId);
  if (old && old.userId !== userId) return;
  const retired = await records.retireFile(userId, fileId);
  if (!retired || !old) return;
  if (ownsPath(userId, old.storageKey)) await discard(old.storageKey);
}

/** POST /api/v1/me/avatar。先鉴权，再校验，再写入存储，然后记 upload_file。 */
export async function postAvatar(req: Request): Promise<Response> {
  const ctx = await requireUser(req, getDeps(req));
  const file = await readAvatar(req);
  const saved = await getAvatarStorage().save({
    userId: ctx.userId,
    bytes: file.bytes,
    contentType: file.contentType,
    ext: file.ext,
  });
  if (!ownsPath(ctx.userId, saved.path)) {
    if (isAvatarObjectPath(saved.path)) await discard(saved.path);
    throw unavailable('avatar_record');
  }
  const filename = saved.path.slice(saved.path.lastIndexOf('/') + 1);
  try {
    const row = await getAvatarRecords().insertFile({
      userId: ctx.userId,
      filename,
      mime: file.contentType,
      size: file.bytes.byteLength,
      storageKey: saved.path,
    });
    return json({ avatar_file_id: row.id, avatar_url: saved.avatarUrl });
  } catch (err) {
    await discard(saved.path);
    if (err instanceof HttpError) throw err;
    throw unavailable('avatar_record');
  }
}

/**
 * PATCH /me 绑定头像。文件必须属于 userId，且对象在 avatars 桶。
 * 不存在或不属于当前用户：404。不是头像对象：400。profile 只存 file id。
 */
export async function bindAvatar(userId: string, fileId: string): Promise<void> {
  if (!isUuid(fileId)) throw invalid('avatar_file_id', 'must_be_uuid');
  if (!isUuid(userId)) throw unavailable('avatar_bind');
  const records = getAvatarRecords();
  const file = await records.findOwned(userId, fileId);
  if (!file) throw notFound();
  if (!ownsPath(userId, file.storageKey)) throw invalid('avatar_file_id', 'not_avatar');
  const where = await getAvatarStorage().probe(file.storageKey);
  if (where !== 'present') throw invalid('avatar_file_id', 'not_avatar');
  const previousId = await records.boundFileId(userId);
  const bound = await records.bindFile(userId, fileId);
  if (!bound) throw notFound();
  if (previousId && previousId !== fileId) await retirePrevious(userId, previousId);
}

/** 清空头像且列已置空之后调用。软删旧行；对象删失败不影响本次清空。 */
export async function releaseAvatar(userId: string, fileId: string): Promise<void> {
  if (!isUuid(userId) || !isUuid(fileId)) return;
  await retirePrevious(userId, fileId);
}

/**
 * 签 600 秒 URL。未设头像、文件不存在、或不在 avatars 路径上时返回 null。
 * sign 抛错或返回的 Promise reject 时返回 null，不向外抛。findById 失败仍向外抛。
 * 字符串参数是 upload_file.id。profile 只认 avatar_file_id；若带 id，则必须与文件的 user_id 一致。
 */
export async function signAvatarUrl(fileIdOrProfile: AvatarSubject): Promise<string | null> {
  const ref = fileIdFrom(fileIdOrProfile);
  if (!ref.fileId) return null;
  const file = await getAvatarRecords().findById(ref.fileId);
  if (!file) return null;
  if (ref.ownerId !== undefined && file.userId !== ref.ownerId) return null;
  if (!ownsPath(file.userId, file.storageKey)) return null;
  const storage = getAvatarStorage();
  try {
    return await storage.sign(file.storageKey);
  } catch {
    return null;
  }
}
