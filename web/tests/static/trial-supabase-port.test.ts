import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  classifyDbUrl,
  classifySupabaseUrl,
  parseArgs,
  resolveSupabasePort,
  runTrial,
  // @ts-expect-error trial.mjs has no declaration file
} from '../../../scripts/local/trial.mjs';

const TRIAL = path.resolve(__dirname, '../../../scripts/local/laoji-trial.ps1');
const FIXTURE = 'http://127.0.0.1:55340/v1';
const ANON = 'secret-anon-value';
const SERVICE = 'secret-service-value';
const BLOCKED = ['3000', '3100', '55321', '55322', '55324', '54329', '5432'];
const base = {
  SUPABASE_URL: 'http://127.0.0.1:55321',
  SUPABASE_ANON_KEY: ANON,
  SUPABASE_SERVICE_ROLE_KEY: SERVICE,
};

type Fetch = (url: string, headers?: unknown, init?: { method?: string }) => Promise<unknown>;

function io(calls: string[] = [], fetch?: Fetch) {
  return {
    fetch: async (url: string, headers?: unknown, init?: { method?: string }) => {
      calls.push(url);
      return fetch ? fetch(url, headers, init) : 200;
    },
    portBusy: async () => false,
    pause: async () => {},
    spawn: () => ({ pid: 4242, kill() {} }),
  };
}

function ps(args: string[], extra: Record<string, string> = {}) {
  const env: NodeJS.ProcessEnv = { NODE_ENV: process.env.NODE_ENV };
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (key.startsWith('SUPABASE_') || key.startsWith('LAOJI_')) continue;
    env[key] = value;
  }
  return spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', ...args], {
    encoding: 'utf8',
    windowsHide: true,
    env: { ...env, ...extra },
  });
}

function field(text: string, name: string) {
  const line = text
    .replace(/\u0000/g, '')
    .split(/\r?\n/)
    .map((item) => item.replace(/^\uFEFF/, ''))
    .find((item) => item.startsWith(`${name}: `));
  return line ? line.slice(name.length + 2).trim() : '';
}

describe('trial supabase port', () => {
  it('缺省 55321，环境变量生效，命令行覆盖环境变量', () => {
    expect(resolveSupabasePort(['--port', '3001'], {}).port).toBe('55321');
    expect(resolveSupabasePort([], { LAOJI_SUPABASE_PORT: '56121' }).port).toBe('56121');
    expect(resolveSupabasePort(['--supabase-port', '056122'], {}).port).toBe('56122');
    expect(
      resolveSupabasePort(['--supabase-port', '56122'], { LAOJI_SUPABASE_PORT: '56121' }).port,
    ).toBe('56122');
    expect(
      resolveSupabasePort(['--supabase-port', '55321'], { LAOJI_SUPABASE_PORT: '56121' }).port,
    ).toBe('55321');
  });

  it('非法端口报 supabase-port，并且不发起连接', async () => {
    for (const bad of ['abc', '55321a', '', '0', '65536', '56121 ', ' 56121', '80.0', '-1']) {
      expect(resolveSupabasePort(['--supabase-port', bad], {}).error).toBe('supabase-port');
      expect(resolveSupabasePort([], { LAOJI_SUPABASE_PORT: bad }).error).toBe('supabase-port');
    }
    expect(resolveSupabasePort(['--supabase-port'], {}).error).toBe('supabase-port');
    expect(resolveSupabasePort(['--supabase-port', '--port'], {}).error).toBe('supabase-port');
    const calls: string[] = [];
    const result = await runTrial(base, ['--port', '3001', '--supabase-port', 'nope'], io(calls));
    const fromEnv = await runTrial(
      { ...base, LAOJI_SUPABASE_PORT: 'nope' },
      ['--port', '3001'],
      io(calls),
    );
    expect(result).toMatchObject({ code: 1, text: 'trial: fail\nsupabase-port: fail\n' });
    expect(fromEnv.text).toBe('trial: fail\nsupabase-port: fail\n');
    expect(calls).toEqual([]);
  });

  it('BLOCKED 仍拦截应用端口，请求只发向 127.0.0.1', async () => {
    for (const port of BLOCKED) {
      expect(parseArgs(['--port', port]).error).toBe('port');
      expect(parseArgs(['--port', port, '--supabase-port', '56121']).error).toBe('port');
    }
    expect(parseArgs(['--port', '3001', '--supabase-port', '55321']).error).toBeUndefined();
    const calls: string[] = [];
    const blocked = await runTrial(base, ['--port', '55321', '--fixture', FIXTURE], io(calls));
    expect(blocked.text).toBe('trial: fail\nport: fail\n');
    expect(classifySupabaseUrl('http://127.0.0.1:55322').reason).toBe('port');
    expect(classifySupabaseUrl('http://127.0.0.1:56121', '56121').origin).toBe(
      'http://127.0.0.1:56121',
    );
    expect(classifySupabaseUrl('http://192.0.2.1:56121', '56121').reason).toBe('cloud');
    const remote = await runTrial(
      { ...base, SUPABASE_URL: 'http://192.0.2.1:56121', LAOJI_SUPABASE_PORT: '56121' },
      ['--port', '3001', '--fixture', FIXTURE],
      io(calls),
    );
    const loopback = await runTrial(
      { ...base, SUPABASE_URL: 'http://localhost:56121' },
      ['--supabase-port', '56121', '--invite', 'Owner@Example.com'],
      io(calls),
    );
    expect(remote.text).toBe('trial: fail\nurl: fail cloud\n');
    expect(loopback.text).toBe('trial: fail\nwhitelist: fail\n');
    expect(calls).toEqual([]);
  });

  it('打印行和邀请 URL 使用解析后的端口', async () => {
    const calls: string[] = [];
    const started = await runTrial(
      { ...base, SUPABASE_URL: 'http://127.0.0.1:56121', LAOJI_SUPABASE_PORT: '56123' },
      ['--port', '3001', '--supabase-port', '56121', '--fixture', FIXTURE],
      io(calls),
    );
    expect(started.code).toBe(0);
    expect(started.text).toContain('supabase: 127.0.0.1:56121');
    expect(started.text).toContain('--supabase-port 56121 --fixture http://127.0.0.1:55340/v1');
    expect(calls.some((url) => url.startsWith('http://127.0.0.1:56121/'))).toBe(true);
    expect(calls.some((url) => url.includes(':55321'))).toBe(false);
    const invites: string[] = [];
    const invite = await runTrial(
      { ...base, SUPABASE_URL: 'http://127.0.0.1:56122' },
      ['--supabase-port', '56122', '--invite', 'Owner@Example.com'],
      io(invites, async (_url, _headers, init) =>
        init?.method === 'GET' ? { status: 200, text: '[]' } : { status: 201, text: '' },
      ),
    );
    expect(invite.code).toBe(0);
    expect(
      invites.some((url) => url.includes('http://127.0.0.1:56122/rest/v1/invite_whitelist')),
    ).toBe(true);
    const mismatch = await runTrial(
      { ...base, SUPABASE_URL: 'http://127.0.0.1:55321', LAOJI_SUPABASE_PORT: '56121' },
      ['--port', '3001', '--fixture', FIXTURE],
      io(),
    );
    expect(mismatch.text).toBe('trial: fail\nurl: fail port\n');
  });

  it('帮助文案带参数，缺省打印仍是 55321', async () => {
    const help = await runTrial({}, ['--help'], io());
    expect(help.code).toBe(0);
    expect(help.text).toContain('--supabase-port <n>');
    const started = await runTrial(base, ['--port', '3001', '--fixture', FIXTURE], io());
    expect(started.code).toBe(0);
    expect(started.text).toContain('supabase: 127.0.0.1:55321');
    expect(started.text).toContain('--port 3001 --fixture http://127.0.0.1:55340/v1');
    expect(started.text).not.toContain('--supabase-port');
  });

  it('print-plan 只在非默认且主机为 127.0.0.1 或 localhost 时透传端口', () => {
    const argv = (args: string[] = [], extra: Record<string, string> = {}) => {
      const got = ps(['-File', TRIAL, '-PrintPlan', ...args], extra);
      expect(got.status).toBe(0);
      return got.stdout;
    };
    expect(field(argv(), 'trial-argv')).toBe('--port 3001 --bridge');
    expect(field(argv(), 'health')).toBe('http://127.0.0.1:55321/auth/v1/health');
    expect(field(argv(['-HealthPort', '55321']), 'trial-argv')).toBe('--port 3001 --bridge');
    expect(field(argv(['-HealthPort', '56121']), 'trial-argv')).toBe(
      '--port 3001 --bridge --supabase-port 56121',
    );
    expect(field(argv([], { LAOJI_LAUNCH_HEALTH_PORT: '56123' }), 'trial-argv')).toBe(
      '--port 3001 --bridge --supabase-port 56123',
    );
    expect(
      field(
        argv(['-Port', '36470', '-HealthUrl', 'http://127.0.0.1:56122/auth/v1/health']),
        'trial-argv',
      ),
    ).toBe('--port 36470 --bridge --supabase-port 56122');
    const remote = argv(['-HealthUrl', 'http://192.0.2.1:56121/auth/v1/health']);
    expect(field(remote, 'trial-argv')).toBe('--port 3001 --bridge');
    expect(field(remote, 'supabase')).toBe('probe');
    const localHost = argv(['-HealthUrl', 'http://localhost:56124/auth/v1/health']);
    expect(field(localHost, 'health')).toBe('http://localhost:56124/auth/v1/health');
    expect(field(localHost, 'trial-argv')).toBe('--port 3001 --bridge --supabase-port 56124');
    expect(field(localHost, 'supabase')).toBe('probe');
    expect(field(argv(['-HealthUrl', 'http://localhost:55321/auth/v1/health']), 'trial-argv')).toBe(
      '--port 3001 --bridge',
    );
  }, 30000);

  it('非默认库端口只接受空或加一，55322 拒绝；--stop 忽略非法端口', async () => {
    const db = 'postgresql://postgres@127.0.0.1:55322/postgres';
    const next = 'postgresql://postgres@127.0.0.1:56122/postgres';
    expect(classifyDbUrl(db).ok && classifyDbUrl('').ok).toBe(true);
    expect(classifyDbUrl('', '56121').ok && classifyDbUrl(next, '56121').ok).toBe(true);
    expect(classifyDbUrl('postgresql://postgres@localhost:56122/postgres', '56121').ok).toBe(true);
    expect(classifyDbUrl(db, '56121').reason).toBe('port');
    expect(classifyDbUrl(next).reason).toBe('port');
    const calls: string[] = [];
    const rejected = await runTrial(
      { ...base, SUPABASE_URL: 'http://127.0.0.1:56121', SUPABASE_DB_URL: db },
      ['--supabase-port', '56121', '--fixture', FIXTURE],
      io(calls),
    );
    expect(rejected.text).toBe('trial: fail\nurl: fail port\n');
    expect(calls).toEqual([]);
    const accepted = await runTrial(
      { ...base, SUPABASE_URL: 'http://127.0.0.1:56121', SUPABASE_DB_URL: next },
      ['--supabase-port', '56121', '--fixture', FIXTURE],
      io(),
    );
    expect(accepted.code).toBe(0);
    const stopIo = { readPid: async () => null, commands: async () => ({}), kill() {} };
    expect(parseArgs(['--supabase-port', 'nope']).error).toBe('supabase-port');
    expect(parseArgs(['--supabase-port', 'nope', '--stop']).stop).toBe(true);
    const stopped = await runTrial(
      { LAOJI_SUPABASE_PORT: 'nope' },
      ['--stop', '--supabase-port', '0'],
      stopIo,
    );
    expect(stopped.text).toBe('trial: fail\nstop: none\n');
    const blocked = await runTrial({ LAOJI_SUPABASE_PORT: 'nope' }, ['--port', '3001'], io());
    expect(blocked.text).toBe('trial: fail\nsupabase-port: fail\n');
  });
});
