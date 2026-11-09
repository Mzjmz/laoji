/**
 * T80-02：生成文件防漂移。--check 不写文件。openapi-typescript 用已安装版本，不安装不升级。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const WEB = path.resolve(__dirname, '../..');
const ROOT = path.resolve(WEB, '..');
const SCRIPT = path.join(WEB, 'scripts/gen-mock-routes.mjs');
const ROUTES = path.join(WEB, 'src/mocks/generated/routes.ts');
const SPEC = path.join(ROOT, 'api/openapi.yaml');
const SCHEMA = path.join(WEB, 'src/api/generated/schema.d.ts');
const OPENAPI_TS = path.join(WEB, 'node_modules/openapi-typescript/bin/cli.js');

function env(): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    TEMP: process.env.TEMP,
    TMP: process.env.TMP,
    PATHEXT: process.env.PATHEXT,
    NODE_ENV: process.env.NODE_ENV ?? 'test',
    APP_ENV: 'dev',
  };
}

function firstDiff(a: Buffer, b: Buffer): string {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && a[i] === b[i]) i++;
  if (i === n && a.length === b.length) return 'identical';
  const ctx = 40;
  const slice = (buf: Buffer) =>
    JSON.stringify(
      buf.subarray(Math.max(0, i - 8), Math.min(buf.length, i + ctx)).toString('utf8'),
    );
  return `offset ${i}: repo ${slice(a)} vs generated ${slice(b)} (len ${a.length}/${b.length})`;
}

describe('generated file drift', () => {
  it('T80-02 gen-mock-routes --check 与仓库 routes.ts 一致', () => {
    const before = fs.statSync(ROUTES);
    const run = spawnSync(process.execPath, [SCRIPT, '--check'], {
      encoding: 'utf8',
      cwd: WEB,
      windowsHide: true,
      env: env(),
      timeout: 15000,
    });
    expect(run.status, run.stderr || run.stdout).toBe(0);
    const after = fs.statSync(ROUTES);
    expect(after.mtimeMs).toBe(before.mtimeMs);
    expect(after.size).toBe(before.size);
  });

  it('T80-02 schema.d.ts 与已安装 openapi-typescript 生成结果一致', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't80-02-schema-'));
    const out = path.join(dir, 'schema.d.ts');
    try {
      const run = spawnSync(process.execPath, [OPENAPI_TS, SPEC, '-o', out], {
        encoding: 'utf8',
        cwd: WEB,
        windowsHide: true,
        env: env(),
        timeout: 60000,
      });
      expect(run.status, run.stderr || run.stdout).toBe(0);
      const repo = fs.readFileSync(SCHEMA);
      const generated = fs.readFileSync(out);
      expect(repo.equals(generated), firstDiff(repo, generated)).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60000);
});
