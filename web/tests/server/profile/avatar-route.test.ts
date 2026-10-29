import { afterEach, describe, expect, it } from 'vitest';
import { POST } from '@/app/api/v1/me/avatar/route';
import { setAvatarRecords, setAvatarStorage } from '@/server/profile/avatar';
import { setDeps, type Deps } from '@/server/kb/context';
import { MockEmbedder } from '@/server/kb/embed';
import { MockLlm } from '@/server/kb/llm';
import type { Repo } from '@/server/kb/repo/types';

/** PRD：jpg/png ≤2MB。用字面字节数，不读 AVATAR_MAX_BYTES。 */
const TWO_MB = 2 * 1024 * 1024;
const THREE_MB = 3 * 1024 * 1024;

const USER = '11111111-1111-4111-8111-111111111111';
const FILE_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const OBJECT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const repo = {
  getProfile: async (id: string) => (id === USER ? { status: 'active' as const } : null),
} as unknown as Repo;

const deps: Deps = {
  repo,
  clock: { now: () => new Date('2026-10-24T00:00:00Z') },
  tokens: {
    verify: async (token: string) => (token === 'ok' ? USER : null),
  },
  rateLimit: async () => ({ ok: true, retryAfterSec: 0 }),
  embedder: new MockEmbedder(),
  llm: new MockLlm(),
};

function jpeg(size: number): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes[0] = 0xff;
  bytes[1] = 0xd8;
  bytes[2] = 0xff;
  return bytes;
}

function install(): void {
  setDeps(deps);
  setAvatarStorage({
    async save(object) {
      const path = `${object.userId}/${OBJECT_ID}.${object.ext}`;
      return {
        path,
        avatarUrl: `https://storage.example/sign/avatars/${path}?token=test`,
      };
    },
    async remove() {},
    async sign() {
      return null;
    },
    async probe() {
      return 'present';
    },
  });
  setAvatarRecords({
    async insertFile() {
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
  });
}

afterEach(() => {
  setDeps(null);
  setAvatarStorage(null);
  setAvatarRecords(null);
});

function withFile(bytes: Uint8Array): Request {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  const form = new FormData();
  form.set('file', new File([copy], 'avatar.jpg', { type: 'image/jpeg' }));
  return new Request('http://local/api/v1/me/avatar', {
    method: 'POST',
    headers: { authorization: 'Bearer ok' },
    body: form,
  });
}

async function call(bytes: Uint8Array) {
  const res = await POST(withFile(bytes), undefined);
  const text = await res.text();
  const json = text ? (JSON.parse(text) as Record<string, unknown>) : null;
  return { status: res.status, json };
}

describe('POST /api/v1/me/avatar 大小边界', () => {
  it('AC-15-1 刚好 2MB 可以通过 POST /api/v1/me/avatar', async () => {
    install();
    const res = await call(jpeg(TWO_MB));
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ avatar_file_id: FILE_ID });
  });

  it('AC-15-1 2MB 加 1 字节被拒绝', async () => {
    install();
    const res = await call(jpeg(TWO_MB + 1));
    expect(res.status).toBe(413);
    expect(res.json).toMatchObject({
      code: 'PAYLOAD_TOO_LARGE',
      message: '头像不能超过 2MB',
      details: { field: 'file', reason: 'too_large' },
    });
    expect(res.json).not.toHaveProperty('avatar_file_id');
  });

  it('AC-15-1 上传 3MB 头像返回 413', async () => {
    install();
    const res = await call(jpeg(THREE_MB));
    expect(res.status).toBe(413);
    expect(res.json).toMatchObject({
      code: 'PAYLOAD_TOO_LARGE',
      message: '头像不能超过 2MB',
      details: { field: 'file', reason: 'too_large' },
    });
    expect(res.json).not.toHaveProperty('avatar_file_id');
  });
});
