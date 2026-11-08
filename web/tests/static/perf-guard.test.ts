import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeAll, describe, expect, it, vi } from 'vitest';

const libPath = path.resolve(__dirname, '../../../scripts/perf/perf.mjs');

type Env = Record<string, string | undefined>;
type Row = { id: string; tags?: string[] };
type StorageInit = { method?: string; body?: string };
type StorageCall = StorageInit & { url: string };
type StorageRes = {
  ok: boolean;
  status: number;
  headers: { get: (name: string) => string | null };
  json: () => Promise<unknown>;
};
type StorageFetch = (url: string, init?: StorageInit) => Promise<StorageRes>;
type PerfLib = {
  TAG: string;
  USER_ID: string;
  refuseReason: (env: Env, urls: string[], argv: string[]) => string | null;
  cleanupPlan: (rows: Row[], tag?: string) => { drop: string[]; kept: string[] };
  entryDeletePath: () => string;
  deleteTagged: (
    env: Env,
    fetchImpl: (
      url: string,
      init: { method?: string },
    ) => Promise<{
      ok: boolean;
      status: number;
      headers: { get: (name: string) => string | null };
    }>,
    argv?: string[],
  ) => Promise<{ deleted: number | null }>;
  splitCounts: (count: number) => { exp: number; main: number };
  runCleanup: (env: Env, argv?: string[], fetchImpl?: StorageFetch) => Promise<unknown>;
};

let lib: PerfLib;

beforeAll(async () => {
  lib = (await import(pathToFileURL(libPath).href)) as PerfLib;
});

const local = 'http://127.0.0.1:55321';
const db = 'postgresql://postgres@127.0.0.1:55322/postgres';

describe('perf target guard', () => {
  it('拒绝生产地址', () => {
    expect(lib.refuseReason({ APP_ENV: 'dev' }, ['https://abcd.supabase.co'], [])).toBe(
      'non-local',
    );
    expect(lib.refuseReason({ APP_ENV: 'production' }, [local], [])).toBe('APP_ENV=production');
    expect(lib.refuseReason({ APP_ENV: 'prod' }, [local], [])).toBe('APP_ENV=production');
    expect(lib.refuseReason({ APP_ENV: 'dev', VERCEL_ENV: 'production' }, [local], [])).toBe(
      'VERCEL_ENV=production',
    );
    expect(lib.refuseReason({ APP_ENV: 'dev' }, [], [])).toBe('bad-url');
    const ref = 'abcdefghijklmnopqrst';
    expect(
      lib.refuseReason(
        { APP_ENV: 'staging', PROD_PROJECT_REF: ref },
        [`https://${ref}.supabase.co`],
        ['--target', 'staging'],
      ),
    ).toBe('PROD_PROJECT_REF');
    expect(
      lib.refuseReason(
        { APP_ENV: 'staging' },
        ['https://my-production.example'],
        ['--target', 'staging'],
      ),
    ).toBe('production-marker');
    expect(lib.refuseReason({ APP_ENV: 'staging' }, ['https://staging.example'], [])).toBe(
      'non-local',
    );
    expect(
      lib.refuseReason({ APP_ENV: 'dev' }, ['https://staging.example'], ['--target', 'staging']),
    ).toBe('non-local');
    expect(
      lib.refuseReason(
        { APP_ENV: 'staging' },
        ['https://staging.example'],
        ['--target', 'staging'],
      ),
    ).toBeNull();
    expect(lib.refuseReason({ APP_ENV: 'dev' }, [local, db], [])).toBeNull();
    expect(lib.refuseReason({}, [local], [])).toBe('APP_ENV-not-dev-or-staging');
  });
});

describe('perf cleanup', () => {
  it('清理只删带标签数据', async () => {
    const rows = [
      { id: 'tagged', tags: [lib.TAG] },
      { id: 'both', tags: [lib.TAG, 'other'] },
      { id: 'plain', tags: ['other'] },
      { id: 'empty', tags: [] },
      { id: 'title-only' },
    ];
    expect(lib.cleanupPlan(rows)).toEqual({
      drop: ['tagged', 'both'],
      kept: ['plain', 'empty', 'title-only'],
    });
    expect(lib.entryDeletePath()).toBe(`entry?tags=cs.%7B${lib.TAG}%7D`);
    expect(lib.splitCounts(10000)).toEqual({ exp: 1000, main: 9000 });
    const calls: { url: string; method: string | undefined }[] = [];
    const deleted = await lib.deleteTagged(
      { APP_ENV: 'dev', SUPABASE_URL: local, SUPABASE_SERVICE_ROLE_KEY: 'local-test-key' },
      async (url, init) => {
        calls.push({ url, method: init.method });
        return { ok: true, status: 200, headers: { get: () => '*/2' } };
      },
    );
    expect(deleted.deleted).toBe(2);
    expect(calls).toEqual([
      { url: `${local}/rest/v1/entry?tags=cs.%7B${lib.TAG}%7D`, method: 'DELETE' },
    ]);
    let called = false;
    await expect(
      lib.deleteTagged(
        { APP_ENV: 'production', SUPABASE_URL: local, SUPABASE_SERVICE_ROLE_KEY: 'k' },
        async () => {
          called = true;
          return { ok: true, status: 200, headers: { get: () => '*/0' } };
        },
      ),
    ).rejects.toThrow(/production/);
    expect(called).toBe(false);
    await expect(
      lib.deleteTagged(
        {
          APP_ENV: 'dev',
          SUPABASE_URL: 'https://abcd.supabase.co',
          SUPABASE_SERVICE_ROLE_KEY: 'k',
        },
        async () => {
          called = true;
          return { ok: true, status: 200, headers: { get: () => '*/0' } };
        },
      ),
    ).rejects.toThrow(/non-local/);
    expect(called).toBe(false);
  });
});

describe('perf cleanup storage', () => {
  const closed = 'http://127.0.0.1:9';
  const key = 'local-test-key';

  function cleanupFetch(deleteStatus = 200): { calls: StorageCall[]; fetchImpl: StorageFetch } {
    const calls: StorageCall[] = [];
    const fetchImpl: StorageFetch = async (url, init = {}) => {
      calls.push({ url, method: init.method, body: init.body });
      if (url.includes('/storage/v1/object/list/exports')) {
        return {
          ok: true,
          status: 200,
          headers: { get: () => null },
          json: async () => [{ name: 'a.zip' }, { name: 'b.zip' }],
        };
      }
      if (url.includes('/storage/v1/object/exports') && init.method === 'DELETE') {
        return {
          ok: deleteStatus >= 200 && deleteStatus < 300,
          status: deleteStatus,
          headers: { get: () => null },
          json: async () => ({}),
        };
      }
      const range = url.includes('tags=not.cs')
        ? '*/4'
        : url.includes('user_id=eq.')
          ? '*/0'
          : url.includes('tags=cs.')
            ? '*/2'
            : '*/6';
      return {
        ok: true,
        status: 200,
        headers: { get: (name) => (name.toLowerCase() === 'content-range' ? range : null) },
        json: async () => [],
      };
    };
    return { calls, fetchImpl };
  }

  it('DELETE 体是 {"prefixes":["<uid>/a.zip",...]}，走注入的 fetch', async () => {
    const { calls, fetchImpl } = cleanupFetch();
    await lib.runCleanup(
      { APP_ENV: 'dev', SUPABASE_URL: closed, SUPABASE_SERVICE_ROLE_KEY: key },
      [],
      fetchImpl,
    );
    const deleted = calls.filter(
      (call) => call.method === 'DELETE' && call.url.includes('/storage/v1/object/exports'),
    );
    expect(deleted).toHaveLength(1);
    expect(deleted[0]?.body).toBe(
      JSON.stringify({ prefixes: [`${lib.USER_ID}/a.zip`, `${lib.USER_ID}/b.zip`] }),
    );
    expect(calls.some((call) => call.url.includes('/storage/v1/object/list/exports'))).toBe(true);
  });

  it('模拟 400 时输出 storage: fail 400', async () => {
    const { calls, fetchImpl } = cleanupFetch(400);
    const lines: string[] = [];
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      lines.push(String(chunk));
      return true;
    });
    try {
      await lib.runCleanup(
        { APP_ENV: 'dev', SUPABASE_URL: closed, SUPABASE_SERVICE_ROLE_KEY: key },
        [],
        fetchImpl,
      );
    } finally {
      spy.mockRestore();
    }
    const storageLines = lines.filter((line) => line.includes('storage:'));
    expect(storageLines).toEqual(['storage: fail 400\n']);
    expect(storageLines.join('')).not.toContain('a.zip');
    expect(storageLines.join('')).not.toContain(key);
    expect(
      calls.some(
        (call) => call.method === 'DELETE' && call.url.includes('/storage/v1/object/exports'),
      ),
    ).toBe(true);
  });

  it('非本机且没有 --target staging 时拒绝且不发请求', async () => {
    let called = false;
    await expect(
      lib.runCleanup(
        {
          APP_ENV: 'staging',
          SUPABASE_URL: 'https://staging.example',
          SUPABASE_SERVICE_ROLE_KEY: key,
        },
        [],
        async () => {
          called = true;
          return { ok: true, status: 200, headers: { get: () => null }, json: async () => [] };
        },
      ),
    ).rejects.toThrow(/non-local/);
    expect(called).toBe(false);
  });
});
