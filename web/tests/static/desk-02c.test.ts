import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BRIDGE_WT_DIR, bridgeFiles, parseArgs, resolveBridgeDir, runTrial,
  // @ts-expect-error trial.mjs has no declaration file
} from '../../../scripts/local/trial.mjs';

const TRIAL = path.resolve(__dirname, '../../../scripts/local/laoji-trial.ps1');
const DEFAULT_BRIDGE = 'D:\\codeSpace\\BigModel\\laoji\\wt\\bridge-trial';
const LAUNCH = 'D:\\codeSpace\\BigModel\\laoji\\tmp\\trial-launch';
const ANON = 'secret-anon-value';
const SERVICE = 'secret-service-value';
function ps(args: string[], extra: Record<string, string> = {}) {
  const env: NodeJS.ProcessEnv = { NODE_ENV: process.env.NODE_ENV };
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined || key.startsWith('SUPABASE_') || key.startsWith('LAOJI_LAUNCH_')) continue;
    env[key] = value;
  }
  return spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', ...args], {
    encoding: 'utf8', windowsHide: true, timeout: 10000, env: { ...env, ...extra },
  });
}
function field(text: string, name: string) {
  const line = text.replace(/\u0000/g, '').split(/\r?\n/).map((item) => item.replace(/^\uFEFF/, '')).find((item) => item.startsWith(`${name}: `));
  return line ? line.slice(name.length + 2).trim() : '';
}
function launchSnap(dir = LAUNCH, out = new Map<string, string>()) {
  if (!fs.existsSync(dir)) return out;
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    const st = fs.statSync(full);
    if (st.isDirectory()) launchSnap(full, out);
    else out.set(full, `${st.size}:${Math.trunc(st.mtimeMs)}`);
  }
  return out;
}
describe('DESK-02c bridge dir', () => {
  it('默认桥目录、PrintPlan 参数和 trial-launch 文件都不变', () => {
    expect(BRIDGE_WT_DIR).toBe(DEFAULT_BRIDGE);
    expect(resolveBridgeDir([], {}).dir).toBe(DEFAULT_BRIDGE);
    expect(resolveBridgeDir(['--port', '3001', '--bridge'], {}).dir).toBe(DEFAULT_BRIDGE);
    const files = bridgeFiles(DEFAULT_BRIDGE);
    expect(files.launcher).toBe(path.join(DEFAULT_BRIDGE, 'launcher.json'));
    expect(files.log).toBe(path.join(DEFAULT_BRIDGE, 'bridge-worker.log'));
    const before = launchSnap();
    const plan = ps(['-File', TRIAL, '-PrintPlan']);
    const after = launchSnap();
    expect(plan.status).toBe(0);
    expect(field(plan.stdout, 'bridge')).toBe(DEFAULT_BRIDGE);
    expect(field(plan.stdout, 'trial-argv')).toBe('--port 3001 --bridge');
    expect([...after.keys()].sort()).toEqual([...before.keys()].sort());
    for (const [file, mark] of before) expect(after.get(file)).toBe(mark);
  });

  it('命令行覆盖环境变量，路径留在临时目录', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'desk-02c-bridge-'));
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'desk-02c-env-'));
    const root = path.resolve(__dirname, '../..', 'test-results');
    fs.mkdirSync(root, { recursive: true });
    const envDir = fs.mkdtempSync(path.join(root, 'desk-02c-'));
    try {
      expect(resolveBridgeDir(['--bridge-dir', dir], { LAOJI_BRIDGE_DIR: other }).dir).toBe(dir);
      expect(resolveBridgeDir(['--port', '3001'], { LAOJI_BRIDGE_DIR: dir }).dir).toBe(dir);
      expect(resolveBridgeDir(['--stop', '--bridge-dir', dir], {}).dir).toBe(dir);
      expect(parseArgs(['--port', '3001', '--bridge', '--bridge-dir', dir]).error).toBeUndefined();
      expect(parseArgs(['--bridge-dir']).error).toBe('bridge-dir');
      const files = bridgeFiles(dir);
      expect(files.launcher).toBe(path.join(dir, 'launcher.json'));
      expect(files.log).toBe(path.join(dir, 'bridge-worker.log'));
      for (const item of [files.dir, files.launcher, files.log]) expect(item.toLowerCase().includes('\\wt\\bridge-trial')).toBe(false);
      const envPath = path.join(envDir, 'bridge.env');
      fs.writeFileSync(envPath, 'LLM_BRIDGE_TOKEN=bridge-token-secret-value\nBRIDGE_DEV_SLOTS=6\n');
      const workers: { env?: Record<string, string>; args?: string[] }[] = [];
      const result = await runTrial({
        SUPABASE_URL: 'http://127.0.0.1:18080', SUPABASE_ANON_KEY: ANON, SUPABASE_SERVICE_ROLE_KEY: SERVICE, LAOJI_BRIDGE_DIR: other,
      }, ['--port', '3001', '--supabase-port', '18080', '--bridge', '--bridge-dir', dir], {
        fetch: async () => 200, portBusy: async () => false, pause: async () => {}, envPath, claim: async () => 204,
        spawn: () => ({ pid: 4242, kill() {} }),
        spawnWorker: (spec: { env?: Record<string, string>; args?: string[] }) => { workers.push(spec); return { pid: 4343, kill() {} }; },
        writePid() {},
      });
      expect(result.code).toBe(0);
      expect(workers[0]?.env?.BRIDGE_WT_DIR).toBe(dir);
      expect(String(workers[0]?.args?.[0])).toMatch(/bridge-worker\\worker\.mjs$/);
      expect(String(workers[0]?.env?.BRIDGE_WT_DIR).toLowerCase().includes('\\wt\\bridge-trial')).toBe(false);
      const bad = await runTrial(
        {},
        ['--port', '3001', '--bridge-dir'], { fetch: async () => 200, portBusy: async () => false, pause: async () => {} });
      expect(bad.text).toBe('trial: fail\nbridge-dir: fail\n');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(other, { recursive: true, force: true });
      fs.rmSync(envDir, { recursive: true, force: true });
    }
  });
  it('ps1 -PrintPlan -BridgeDir 的 bridge 和 trial-argv 指向同一临时目录', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'desk-02c-plan-'));
    try {
      const got = ps(['-File', TRIAL, '-PrintPlan', '-BridgeDir', dir]);
      expect(got.status).toBe(0);
      expect(field(got.stdout, 'bridge')).toBe(dir);
      expect(field(got.stdout, 'trial-argv')).toBe(`--port 3001 --bridge --bridge-dir ${dir}`);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('DESK-02c PrintPlan EdgeUserDataDir', () => {
  it('不存在目录和空目录在 10 秒内打印 window 与 edge-user-data', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'desk-02c-edge-'));
    try {
      const exe = path.join(root, 'edge-stub.exe');
      const missing = path.join(root, 'missing');
      const empty = path.join(root, 'empty');
      fs.writeFileSync(exe, '');
      fs.mkdirSync(empty);
      for (const dir of [missing, empty]) {
        const got = ps(['-File', TRIAL, '-PrintPlan', '-EdgeUserDataDir', dir], { LAOJI_LAUNCH_EDGE: exe });
        expect(got.status).toBe(0);
        expect(got.stdout).toContain('window:');
        expect(field(got.stdout, 'edge-user-data')).toBe(dir);
        expect(field(got.stdout, 'branch')).toBe('app');
        const window = field(got.stdout, 'window');
        expect(window).toContain(`--user-data-dir="${dir}"`);
        expect(window).toContain('--app=http://127.0.0.1:3001/');
      }
      expect(fs.existsSync(missing)).toBe(false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 25000);
});
