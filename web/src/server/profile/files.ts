import 'server-only';
import { getServiceClient, type Env } from '@/server/db/supabase';
import { HttpError } from '@/server/http/respond';
import { isUuid } from '@/server/http/validate';
import {
  AVATAR_BUCKET,
  AVATAR_FILE_PURPOSE,
  AVATAR_MAX_BYTES,
  isAvatarObjectPath,
  type AvatarFileRow,
  type AvatarRecords,
  type NewAvatarFile,
} from './port';

type Row = Record<string, unknown>;
interface DbError {
  message: string;
}
interface DbResult<T> {
  data: T;
  error: DbError | null;
}

/** 窄接口，便于单测注入；SupabaseClient.from 满足该形状。 */
export interface AvatarQuery {
  insert(values: Row): AvatarQuery;
  update(values: Row): AvatarQuery;
  select(columns: string): AvatarQuery;
  eq(column: string, value: string): AvatarQuery;
  is(column: string, value: null): AvatarQuery;
  maybeSingle(): Promise<DbResult<Row | null>>;
  single(): Promise<DbResult<Row | null>>;
}
export interface AvatarDb {
  from(table: string): AvatarQuery;
}

function fail(op: string): never {
  console.error(JSON.stringify({ code: 'INTERNAL_ERROR', op }));
  throw new HttpError('INTERNAL_ERROR', '服务暂时不可用，请稍后再试');
}

const FILE_COLS = 'id,user_id,storage_key,file_deleted_at';

function fileRow(data: Row | null, op: string): AvatarFileRow | null {
  if (!data || data.file_deleted_at != null) return null;
  const id = data.id;
  const userId = data.user_id;
  const storageKey = data.storage_key;
  if (typeof id !== 'string' || !isUuid(id)) fail(op);
  if (typeof userId !== 'string' || !isUuid(userId)) fail(op);
  if (typeof storageKey !== 'string' || storageKey.length === 0) fail(op);
  return { id, userId, storageKey };
}

type StorageDb = {
  storage?: {
    from(bucket: string): {
      remove(paths: string[]): Promise<{ error: { message?: string } | null }>;
    };
  };
};

/** 删对象失败只记操作名。指针已经写上时，这次失败不向外抛。没有 storage 的替身不删对象。 */
async function discardStored(db: AvatarDb, path: string): Promise<void> {
  const storage = (db as AvatarDb & StorageDb).storage;
  if (!storage) return;
  try {
    const removed = await storage.from(AVATAR_BUCKET).remove([path]);
    if (removed?.error) {
      console.error(JSON.stringify({ code: 'INTERNAL_ERROR', op: 'avatar_cleanup' }));
    }
  } catch {
    console.error(JSON.stringify({ code: 'INTERNAL_ERROR', op: 'avatar_cleanup' }));
  }
}

async function liveAvatarKey(db: AvatarDb, userId: string, fileId: string): Promise<string | null> {
  const old = await db
    .from('upload_file')
    .select(FILE_COLS)
    .eq('id', fileId)
    .eq('user_id', userId)
    .is('file_deleted_at', null)
    .maybeSingle();
  if (old.error) fail('avatar_bind');
  const file = fileRow(old.data, 'avatar_bind');
  if (!file || file.userId !== userId) return null;
  if (!file.storageKey.startsWith(`${userId}/`) || !isAvatarObjectPath(file.storageKey))
    return null;
  return file.storageKey;
}

function assertNew(row: NewAvatarFile): void {
  const filename = row.storageKey.slice(row.userId.length + 1);
  if (
    !isUuid(row.userId) ||
    !isAvatarObjectPath(row.storageKey) ||
    !row.storageKey.startsWith(`${row.userId}/`) ||
    row.filename !== filename ||
    (row.mime !== 'image/jpeg' && row.mime !== 'image/png') ||
    !Number.isInteger(row.size) ||
    row.size < 0 ||
    row.size > AVATAR_MAX_BYTES
  ) {
    fail('avatar_record');
  }
}

/**
 * service_role 写 upload_file 与 profile.avatar_file_id。
 * 0001 的 mime / purpose check 还不允许图片和 avatar。这里仍写真实值，
 * 不改成 application/pdf 或 purpose=entry（那会进文档解析）。插入失败由上传流程删对象。
 */
export function createSupabaseAvatarRecords(db: AvatarDb): AvatarRecords {
  return {
    async insertFile(row) {
      assertNew(row);
      const inserted = await db
        .from('upload_file')
        .insert({
          user_id: row.userId,
          filename: row.filename,
          mime: row.mime,
          size: row.size,
          storage_key: row.storageKey,
          purpose: AVATAR_FILE_PURPOSE,
          parse_status: 'done',
        })
        .select('id')
        .single();
      if (inserted.error || !inserted.data) fail('avatar_record');
      const id = inserted.data.id;
      if (typeof id !== 'string' || !isUuid(id)) fail('avatar_record');
      return { id };
    },
    async findOwned(userId, fileId) {
      if (!isUuid(userId) || !isUuid(fileId)) return null;
      const found = await db
        .from('upload_file')
        .select(FILE_COLS)
        .eq('id', fileId)
        .eq('user_id', userId)
        .is('file_deleted_at', null)
        .maybeSingle();
      if (found.error) fail('avatar_file_read');
      const file = fileRow(found.data, 'avatar_file_read');
      if (file && file.userId !== userId) return null;
      return file;
    },
    async findById(fileId) {
      if (!isUuid(fileId)) return null;
      const found = await db
        .from('upload_file')
        .select(FILE_COLS)
        .eq('id', fileId)
        .is('file_deleted_at', null)
        .maybeSingle();
      if (found.error) fail('avatar_file_read');
      return fileRow(found.data, 'avatar_file_read');
    },
    async boundFileId(userId) {
      if (!isUuid(userId)) return null;
      const found = await db
        .from('profile')
        .select('avatar_file_id')
        .eq('id', userId)
        .maybeSingle();
      if (found.error) fail('avatar_bind');
      const id = found.data?.avatar_file_id;
      if (typeof id !== 'string' || !isUuid(id)) return null;
      return id;
    },
    async bindFile(userId, fileId) {
      if (!isUuid(userId) || !isUuid(fileId)) fail('avatar_bind');
      const current = await db
        .from('profile')
        .select('avatar_file_id')
        .eq('id', userId)
        .maybeSingle();
      if (current.error) fail('avatar_bind');
      const raw = current.data?.avatar_file_id;
      const previousId = typeof raw === 'string' && isUuid(raw) && raw !== fileId ? raw : null;
      const previousKey = previousId ? await liveAvatarKey(db, userId, previousId) : null;
      const updated = await db
        .from('profile')
        .update({ avatar_file_id: fileId })
        .eq('id', userId)
        .select('id')
        .maybeSingle();
      if (updated.error) fail('avatar_bind');
      if (!updated.data) return false;
      if (!previousId) return true;
      const retired = await db
        .from('upload_file')
        .update({ file_deleted_at: new Date().toISOString() })
        .eq('id', previousId)
        .eq('user_id', userId)
        .is('file_deleted_at', null)
        .select('id')
        .maybeSingle();
      if (retired.error) fail('avatar_retire');
      if (retired.data && previousKey) await discardStored(db, previousKey);
      return true;
    },
    async retireFile(userId, fileId) {
      if (!isUuid(userId) || !isUuid(fileId)) return false;
      const updated = await db
        .from('upload_file')
        .update({ file_deleted_at: new Date().toISOString() })
        .eq('id', fileId)
        .eq('user_id', userId)
        .is('file_deleted_at', null)
        .select('id')
        .maybeSingle();
      if (updated.error) fail('avatar_retire');
      return updated.data !== null;
    },
  };
}

export function supabaseAvatarRecords(env: Env = process.env): AvatarRecords {
  return createSupabaseAvatarRecords(getServiceClient(env) as unknown as AvatarDb);
}
