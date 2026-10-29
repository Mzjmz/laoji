import { afterEach, describe, expect, it } from 'vitest';
import { POST } from '@/app/api/v1/me/avatar/route';
import { setAvatarRecords, setAvatarStorage } from '@/server/profile/avatar';
import {
  AVATAR_MAX_BYTES,
  type AvatarObject,
  type AvatarRecords,
  type AvatarStorage,
  type NewAvatarFile,
} from '@/server/profile/port';
import { setDeps, type Deps } from '@/server/kb/context';
import { MockEmbedder } from '@/server/kb/embed';
import { MockLlm } from '@/server/kb/llm';
import type { Repo } from '@/server/kb/repo/types';

const USER = '11111111-1111-4111-8111-111111111111';
const DISABLED = '22222222-2222-4222-8222-222222222222';
const GHOST = '33333333-3333-4333-8333-333333333333';
const FILE_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const OBJECT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const profiles: Record<string, { status: 'active' | 'disabled' } | null> = {
  [USER]: { status: 'active' },
  [DISABLED]: { status: 'disabled' },
};
const repo = {
  getProfile: async (id: string) => profiles[id] ?? null,
} as unknown as Repo;

const deps: Deps = {
  repo,
  clock: { now: () => new Date('2026-10-23T00:00:00Z') },
  tokens: {
    verify: async (token: string) => {
      if (token === 'ok') return USER;
      if (token === 'off') return DISABLED;
      if (token === 'ghost') return GHOST;
      return null;
    },
  },
  rateLimit: async () => ({ ok: true, retryAfterSec: 0 }),
  embedder: new MockEmbedder(),
  llm: new MockLlm(),
};

function jpeg(size = 32): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes[0] = 0xff;
  bytes[1] = 0xd8;
  bytes[2] = 0xff;
  return bytes;
}

function png(size = 32): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return bytes;
}

function install() {
  const saved: AvatarObject[] = [];
  const inserted: NewAvatarFile[] = [];
  const removed: string[] = [];
  const storage: AvatarStorage = {
    async save(object) {
      saved.push(object);
      const path = `${object.userId}/${OBJECT_ID}.${object.ext}`;
      return {
        path,
        avatarUrl: `https://storage.example/sign/avatars/${path}?token=test`,
      };
    },
    async remove(path) {
      removed.push(path);
    },
    async sign() {
      return null;
    },
    async probe() {
      return 'present';
    },
  };
  const records: AvatarRecords = {
    async insertFile(row) {
      inserted.push(row);
      return { id: FILE_ID };
    },
    async findOwned() {
      return null;
    },
    async findById() {
      return null;
    },
    async boundFileId() {
      return null;
    },
    async bindFile() {
      return false;
    },
    async retireFile() {
      return false;
    },
  };
  setDeps(deps);
  setAvatarStorage(storage);
  setAvatarRecords(records);
  return { saved, inserted, removed };
}

afterEach(() => {
  setDeps(null);
  setAvatarStorage(null);
  setAvatarRecords(null);
});

async function call(req: Request) {
  const res = await POST(req, undefined);
  const text = await res.text();
  const json = text ? (JSON.parse(text) as Record<string, unknown>) : null;
  return { status: res.status, json, text };
}

function authed(token: string | undefined, init: RequestInit = {}): Request {
  const headers = new Headers(init.headers);
  if (token) headers.set('authorization', `Bearer ${token}`);
  return new Request('http://local/api/v1/me/avatar', { ...init, method: 'POST', headers });
}

function withFile(
  bytes: Uint8Array,
  type: string,
  token: string | null = 'ok',
  name = 'avatar',
): Request {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  const form = new FormData();
  form.set('file', new File([copy], name, { type }));
  return authed(token === null ? undefined : token, { body: form });
}

/** 手写 multipart，保留带参数的 Content-Type（File 构造会丢掉参数）。 */
function multipart(bytes: Uint8Array, contentType: string, token = 'ok'): Request {
  const boundary = '----avatar-test';
  const head =
    `--${boundary}\r\n` +
    'Content-Disposition: form-data; name="file"; filename="a.jpg"\r\n' +
    `Content-Type: ${contentType}\r\n\r\n`;
  const tail = `\r\n--${boundary}--\r\n`;
  const headBytes = new TextEncoder().encode(head);
  const tailBytes = new TextEncoder().encode(tail);
  const body = new Uint8Array(headBytes.length + bytes.length + tailBytes.length);
  body.set(headBytes, 0);
  body.set(bytes, headBytes.length);
  body.set(tailBytes, headBytes.length + bytes.length);
  return authed(token, {
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
    body,
  });
}

describe('POST /api/v1/me/avatar', () => {
  it('未登录、token 无效、无 profile 为 401，不写存储也不写记录', async () => {
    const { saved, inserted } = install();
    for (const token of [null, 'bad', 'ghost']) {
      const res = await call(withFile(jpeg(), 'image/jpeg', token));
      expect(res.status).toBe(401);
      expect(res.json).toMatchObject({ code: 'UNAUTHORIZED' });
    }
    expect(saved).toEqual([]);
    expect(inserted).toEqual([]);
  });

  it('停用账号 403 ACCOUNT_DISABLED，不写存储', async () => {
    const { saved, inserted } = install();
    const res = await call(withFile(jpeg(), 'image/jpeg', 'off'));
    expect(res.status).toBe(403);
    expect(res.json).toMatchObject({ code: 'ACCOUNT_DISABLED' });
    expect(saved).toEqual([]);
    expect(inserted).toEqual([]);
  });

  it('缺 file、非文件字段、非 multipart 为 400', async () => {
    const { inserted } = install();
    const empty = new FormData();
    const missing = await call(authed('ok', { body: empty }));
    expect(missing.status).toBe(400);
    expect(missing.json).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: { field: 'file', reason: 'required' },
    });

    const text = new FormData();
    text.set('file', 'not-a-file');
    const stringField = await call(authed('ok', { body: text }));
    expect(stringField.status).toBe(400);
    expect(stringField.json).toMatchObject({ code: 'VALIDATION_ERROR' });

    const jsonBody = await call(
      authed('ok', {
        headers: { 'content-type': 'application/json' },
        body: '{}',
      }),
    );
    expect(jsonBody.status).toBe(400);
    expect(jsonBody.json).toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(inserted).toEqual([]);
  });

  it('AC-15-1 超过 2MB 返回 413 PAYLOAD_TOO_LARGE，刚好 2MB 仍可上传', async () => {
    const { saved, inserted } = install();
    const big = await call(withFile(jpeg(AVATAR_MAX_BYTES + 1), 'image/jpeg'));
    expect(big.status).toBe(413);
    expect(big.json).toMatchObject({
      code: 'PAYLOAD_TOO_LARGE',
      message: '头像不能超过 2MB',
    });
    expect(saved).toEqual([]);

    const threeMb = await call(withFile(jpeg(3 * 1024 * 1024), 'image/jpeg'));
    expect(threeMb.status).toBe(413);
    expect(threeMb.json).toMatchObject({ code: 'PAYLOAD_TOO_LARGE' });

    const edge = await call(withFile(jpeg(AVATAR_MAX_BYTES), 'image/jpeg'));
    expect(edge.status).toBe(200);
    expect(saved).toHaveLength(1);
    expect(saved[0]?.bytes.byteLength).toBe(AVATAR_MAX_BYTES);
    expect(inserted).toHaveLength(1);
    expect(inserted[0]?.size).toBe(AVATAR_MAX_BYTES);
  });

  it('声明的正文超过 2MB 余量时 413，未登录仍是 401', async () => {
    const { saved, inserted } = install();
    const huge = await call(
      authed('ok', {
        headers: {
          'content-type': 'multipart/form-data; boundary=----bound',
          'content-length': String(8 * 1024 * 1024),
        },
        body: '------bound--\r\n',
      }),
    );
    expect(huge.status).toBe(413);
    expect(huge.json).toMatchObject({ code: 'PAYLOAD_TOO_LARGE' });
    expect(saved).toEqual([]);
    expect(inserted).toEqual([]);

    const anon = await call(
      authed(undefined, {
        headers: { 'content-length': String(8 * 1024 * 1024) },
        body: 'x',
      }),
    );
    expect(anon.status).toBe(401);
  });

  it('MIME 或文件头不是 jpg/png 时 415，不写存储', async () => {
    const { saved, inserted } = install();
    const cases: { bytes: Uint8Array; type: string }[] = [
      { bytes: jpeg(), type: 'image/gif' },
      { bytes: jpeg(), type: 'application/octet-stream' },
      { bytes: jpeg(), type: 'image/png' },
      { bytes: png(), type: 'image/jpeg' },
      { bytes: png(), type: 'image/jpg' },
      { bytes: new Uint8Array(16), type: 'image/jpeg' },
      { bytes: jpeg(), type: '' },
      { bytes: new Uint8Array([0x47, 0x49, 0x46, 0x38]), type: 'image/gif' },
    ];
    for (const item of cases) {
      const res = await call(withFile(item.bytes, item.type, 'ok', 'a.exe'));
      expect(res.status).toBe(415);
      expect(res.json).toMatchObject({
        code: 'UNSUPPORTED_FILE_TYPE',
        message: '只支持 jpg 或 png',
      });
    }
    expect(saved).toEqual([]);
    expect(inserted).toEqual([]);
  });

  it('jpg 与 png 上传成功，返回 file id 和签名 URL，记录带 user_id', async () => {
    const { saved, inserted, removed } = install();
    const jpg = await call(withFile(jpeg(), 'image/jpeg', 'ok', 'me.JPG'));
    const path = `${USER}/${OBJECT_ID}.jpg`;
    expect(jpg.status).toBe(200);
    expect(jpg.json).toEqual({
      avatar_file_id: FILE_ID,
      avatar_url: `https://storage.example/sign/avatars/${path}?token=test`,
    });
    expect(saved[0]).toMatchObject({ userId: USER, contentType: 'image/jpeg', ext: 'jpg' });
    expect(saved[0]?.bytes).toEqual(jpeg());
    expect(inserted[0]).toEqual({
      userId: USER,
      filename: `${OBJECT_ID}.jpg`,
      mime: 'image/jpeg',
      size: jpeg().byteLength,
      storageKey: path,
    });
    expect(inserted[0]?.filename).not.toContain('me');

    const alias = await call(multipart(jpeg(), 'image/jpg; charset=binary'));
    expect(alias.status).toBe(200);
    expect(alias.json).toMatchObject({ avatar_file_id: FILE_ID });
    expect(saved[1]).toMatchObject({ contentType: 'image/jpeg', ext: 'jpg' });

    const upper = await call(withFile(png(), 'IMAGE/PNG'));
    expect(upper.status).toBe(200);
    expect(upper.json).toMatchObject({ avatar_file_id: FILE_ID });
    expect(saved[2]).toMatchObject({ userId: USER, contentType: 'image/png', ext: 'png' });
    expect(inserted[2]).toMatchObject({
      userId: USER,
      mime: 'image/png',
      filename: `${OBJECT_ID}.png`,
    });
    expect(removed).toEqual([]);
  });

  it('存储失败返回 500，不写记录，响应不含内部地址', async () => {
    const { inserted } = install();
    setAvatarStorage({
      async save() {
        throw new Error('https://leak.example/object?token=secret');
      },
      async remove() {
        throw new Error('should-not-remove');
      },
      async sign() {
        return null;
      },
      async probe() {
        return 'absent';
      },
    });
    const res = await call(withFile(png(), 'image/png'));
    expect(res.status).toBe(500);
    expect(res.json).toMatchObject({ code: 'INTERNAL_ERROR' });
    expect(res.text).not.toContain('leak.example');
    expect(res.text).not.toContain('secret');
    expect(inserted).toEqual([]);
  });

  it('记录写入失败时删除刚上传的对象，响应 500 且不含签名', async () => {
    const { removed } = install();
    const path = `${USER}/${OBJECT_ID}.png`;
    setAvatarRecords({
      async insertFile() {
        throw new Error('check violation https://leak.example/db?token=dbsecret');
      },
      async findOwned() {
        return null;
      },
      async findById() {
        return null;
      },
      async boundFileId() {
        return null;
      },
      async bindFile() {
        return false;
      },
      async retireFile() {
        return false;
      },
    });
    const res = await call(withFile(png(), 'image/png'));
    expect(res.status).toBe(500);
    expect(res.json).toMatchObject({ code: 'INTERNAL_ERROR' });
    expect(res.text).not.toContain('leak.example');
    expect(res.text).not.toContain('token');
    expect(res.text).not.toContain(path);
    expect(removed).toEqual([path]);
  });
});
