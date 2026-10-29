import 'server-only';

/** 私有桶。对象路径 {user_id}/{uuid}.{ext}，与账号隔离。 */
export const AVATAR_BUCKET = 'avatars';
/** jpg/png ≤2MB（AC-15-1 / PRD profile.avatar_too_large）。 */
export const AVATAR_MAX_BYTES = 2 * 1024 * 1024;
/** 签名 URL 有效期，与 Storage 下载口径一致（10 分钟）。 */
export const AVATAR_SIGNED_URL_SEC = 600;
/**
 * 目标 upload_file.purpose。0001 的 check 还没有这个值，
 * 插入会被拒绝，直到 L1 放宽约束。不要改成 entry 或 resume 充数。
 */
export const AVATAR_FILE_PURPOSE = 'avatar';

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const AVATAR_PATH = new RegExp(`^${UUID}/${UUID}\\.(jpg|png)$`, 'i');

/** 只接受本模块生成的对象路径，拒绝 `..` 和客户端文件名。 */
export function isAvatarObjectPath(path: string): boolean {
  return AVATAR_PATH.test(path);
}

export interface AvatarObject {
  userId: string;
  bytes: Uint8Array;
  contentType: 'image/jpeg' | 'image/png';
  ext: 'jpg' | 'png';
}

/**
 * 头像存储端口。生产实现写 Supabase Storage；测试注入 mock，不连真实网络。
 * avatarUrl 是签名 URL，调用方不得写入日志或 profile（开发规范 §8）。
 */
export interface AvatarStorage {
  save(object: AvatarObject): Promise<{ path: string; avatarUrl: string }>;
  remove(path: string): Promise<void>;
  /** 对象在 avatars 桶时返回 600 秒签名 URL；不在桶里返回 null。传输失败抛 HttpError。 */
  sign(path: string): Promise<string | null>;
  /** present：对象在 avatars 桶。absent：不在。传输失败抛 HttpError。 */
  probe(path: string): Promise<'present' | 'absent'>;
}

export interface NewAvatarFile {
  userId: string;
  filename: string;
  mime: 'image/jpeg' | 'image/png';
  size: number;
  storageKey: string;
}

export interface AvatarFileRow {
  id: string;
  userId: string;
  storageKey: string;
}

/** upload_file 与 profile.avatar_file_id。测试注入内存实现，不连网。 */
export interface AvatarRecords {
  insertFile(row: NewAvatarFile): Promise<{ id: string }>;
  /** 只返回该用户自己的行。 */
  findOwned(userId: string, fileId: string): Promise<AvatarFileRow | null>;
  findById(fileId: string): Promise<AvatarFileRow | null>;
  /** 当前 profile.avatar_file_id。没有 profile，或不是 uuid 时返回 null。 */
  boundFileId(userId: string): Promise<string | null>;
  /**
   * 把 profile.avatar_file_id 设为 fileId。不写 avatar_url。
   * profile 不存在时返回 false。
   * 生产实现在成功后软删不同的旧行，并尽力删除 avatars 对象。
   */
  bindFile(userId: string, fileId: string): Promise<boolean>;
  /**
   * 软删该用户的 upload_file：写 file_deleted_at。
   * 行不存在、已软删或不属于 userId 时返回 false，不改其它行。
   */
  retireFile(userId: string, fileId: string): Promise<boolean>;
}

/** GET /me 可传入 profile。只读 avatar_file_id，忽略 avatar_url。字符串则视为 file id。 */
export interface AvatarProfileRef {
  id?: string;
  avatar_file_id?: string | null;
}

export type AvatarSubject = string | AvatarProfileRef | null | undefined;
