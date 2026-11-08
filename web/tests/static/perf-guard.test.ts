import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';

const libPath = path.resolve(__dirname, '../../../scripts/perf/perf.mjs');

type Env = Record<string, string | undefined>;
type Row = { id: string; tags?: string[] };
type PerfLib = {
  TAG: string;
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

  // DEFECT: staging Storage DELETE /object/exports 返回 400 "body must be object"。
  // removeStorage 发送 JSON.stringify(paths) 数组，错误被吞掉，导出 zip 会留下。
  it.fails('DEFECT storage 删除体是 JSON 数组，当前接口要求带 prefixes 的对象', () => {
    const source = fs.readFileSync(libPath, 'utf8');
    const body = source.slice(source.indexOf('async function removeStorage'));
    expect(body).toMatch(/JSON\.stringify\(\{\s*prefixes:/);
  });
});
