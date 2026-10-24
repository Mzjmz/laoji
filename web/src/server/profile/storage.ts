import 'server-only';
import { getServiceClient, type Env } from '@/server/db/supabase';
import { HttpError } from '@/server/http/respond';
import { isUuid } from '@/server/http/validate';
import {
  AVATAR_BUCKET,
  AVATAR_SIGNED_URL_SEC,
  isAvatarObjectPath,
  type AvatarObject,
  type AvatarStorage,
} from './port';

interface StorageError {
  message: string;
}
interface UploadResult {
  error: StorageError | null;
}
interface SignResult {
  data: { signedUrl: string } | null;
  error: StorageError | null;
}
interface ListResult {
  data: { name: string }[] | null;
  error: StorageError | null;
}
interface RemoveResult {
  error: StorageError | null;
}

/** 窄接口，便于单测注入；SupabaseClient.storage 满足该形状。 */
export interface AvatarBucketApi {
  upload(
    path: string,
    body: Uint8Array,
    options?: { contentType?: string; upsert?: boolean },
  ): Promise<UploadResult>;
  createSignedUrl(path: string, expiresIn: number): Promise<SignResult>;
  remove(paths: string[]): Promise<RemoveResult>;
  list(prefix: string, options?: { search?: string; limit?: number }): Promise<ListResult>;
}
export interface AvatarStorageClient {
  storage: {
    from(bucket: string): AvatarBucketApi;
  };
}

function fail(op: string): never {
  console.error(JSON.stringify({ code: 'INTERNAL_ERROR', op }));
  throw new HttpError('INTERNAL_ERROR', '服务暂时不可用，请稍后再试');
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}

/** 只认对象缺失。Bucket not found 仍是 500，避免桶还没建时绑成 400。 */
function objectMissing(error: StorageError): boolean {
  return /object not found/i.test(error.message);
}

async function call<T>(op: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof HttpError) throw err;
    fail(op);
  }
}

/** 删失败只记操作名，不记路径和驱动返回的正文（可能夹带签名）。 */
async function bestEffortRemove(bucket: AvatarBucketApi, path: string): Promise<void> {
  try {
    const removed = await bucket.remove([path]);
    if (removed.error) {
      console.error(JSON.stringify({ code: 'INTERNAL_ERROR', op: 'avatar_cleanup' }));
    }
  } catch {
    console.error(JSON.stringify({ code: 'INTERNAL_ERROR', op: 'avatar_cleanup' }));
  }
}

function bucketOf(client: AvatarStorageClient): AvatarBucketApi {
  return client.storage.from(AVATAR_BUCKET);
}

/** service_role 写入私有桶。路径只由 user_id（uuid）与新 uuid 组成，不采用客户端文件名。 */
export function createSupabaseAvatarStorage(client: AvatarStorageClient): AvatarStorage {
  return {
    async save(object: AvatarObject) {
      const expected = object.ext === 'jpg' ? 'image/jpeg' : 'image/png';
      if (!isUuid(object.userId) || object.contentType !== expected) fail('avatar_upload');
      const path = `${object.userId}/${crypto.randomUUID()}.${object.ext}`;
      const bucket = bucketOf(client);
      let uploaded: UploadResult;
      try {
        uploaded = await bucket.upload(path, object.bytes, {
          contentType: object.contentType,
          upsert: false,
        });
      } catch {
        await bestEffortRemove(bucket, path);
        fail('avatar_upload');
      }
      if (uploaded.error) fail('avatar_upload');
      let signed: SignResult;
      try {
        signed = await bucket.createSignedUrl(path, AVATAR_SIGNED_URL_SEC);
      } catch {
        await bestEffortRemove(bucket, path);
        fail('avatar_sign');
      }
      const url = signed.error ? '' : (signed.data?.signedUrl ?? '');
      if (!isHttpUrl(url)) {
        await bestEffortRemove(bucket, path);
        fail('avatar_sign');
      }
      return { path, avatarUrl: url };
    },
    async remove(path: string) {
      if (!isAvatarObjectPath(path)) fail('avatar_remove');
      const removed = await call('avatar_remove', () => bucketOf(client).remove([path]));
      if (removed.error) fail('avatar_remove');
    },
    async sign(path: string) {
      if (!isAvatarObjectPath(path)) return null;
      const signed = await call('avatar_sign', () =>
        bucketOf(client).createSignedUrl(path, AVATAR_SIGNED_URL_SEC),
      );
      if (signed.error) {
        if (objectMissing(signed.error)) return null;
        fail('avatar_sign');
      }
      const url = signed.data?.signedUrl ?? '';
      if (!url) return null;
      if (!isHttpUrl(url)) fail('avatar_sign');
      return url;
    },
    async probe(path: string) {
      if (!isAvatarObjectPath(path)) return 'absent';
      const slash = path.lastIndexOf('/');
      const folder = path.slice(0, slash);
      const name = path.slice(slash + 1);
      const listed = await call('avatar_probe', () =>
        bucketOf(client).list(folder, { search: name, limit: 100 }),
      );
      if (listed.error) {
        if (objectMissing(listed.error)) return 'absent';
        fail('avatar_probe');
      }
      return (listed.data ?? []).some((item) => item.name === name) ? 'present' : 'absent';
    },
  };
}

export function supabaseAvatarStorage(env: Env = process.env): AvatarStorage {
  return createSupabaseAvatarStorage(getServiceClient(env) as unknown as AvatarStorageClient);
}
