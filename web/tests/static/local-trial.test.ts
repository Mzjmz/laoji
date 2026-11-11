import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildChildEnv,
  classifySupabaseUrl,
  realFetch,
  runTrial,
  stopTargets,
  // @ts-expect-error trial.mjs has no declaration file
} from '../../../scripts/local/trial.mjs';

const SCRIPT = path.join(path.resolve(__dirname, '../../..'), 'scripts/local/trial.mjs');
const ANON = 'secret-anon-value';
const SERVICE = 'secret-service-value';
const FIXTURE = 'http://127.0.0.1:55340/v1';
const base = {
  SUPABASE_URL: 'http://127.0.0.1:55321',
  SUPABASE_ANON_KEY: ANON,
  SUPABASE_SERVICE_ROLE_KEY: SERVICE,
};

type Spec = {
  port?: string;
  env?: NodeJS.ProcessEnv;
  args?: string[];
  windowsHide?: boolean;
  shell?: boolean;
};

type Bag = {
  calls?: string[];
  spawned?: Spec[];
  workers?: Spec[];
  kills?: number[];
  busy?: boolean;
  claimStatus?: number;
  claims?: { url: string; headers: Record<string, string> }[];
  envPath?: string;
  randomToken?: () => string;
  pids?: { owner?: number; next?: number; worker?: number }[];
};

function io(bag: Bag = {}) {
  const proc = (pid: number, into?: Spec[]) => (spec: Spec) => {
    into?.push(spec);
    return {
      pid,
      kill() {
        bag.kills?.push(pid);
      },
    };
  };
  return {
    fetch: async (url: string) => {
      bag.calls?.push(url);
      return 200;
    },
    portBusy: async () => bag.busy === true,
    claimTries: 1,
    pause: async () => {},
    envPath: bag.envPath,
    randomToken: bag.randomToken,
    claim: async (url: string, headers: Record<string, string>) => {
      bag.claims?.push({ url, headers });
      return bag.claimStatus ?? 204;
    },
    writePid: (record: { owner: number; next: number; worker: number }) => {
      bag.pids?.push(record);
    },
    spawn: proc(4242, bag.spawned),
    spawnWorker: proc(4343, bag.workers),
  };
}

describe('local trial', () => {
  it('拒绝云 URL、staging 和 production，且不发起连接', async () => {
    const calls: string[] = [];
    const cloud = await runTrial(
      { ...base, SUPABASE_URL: 'https://abc.supabase.co' },
      ['--port', '3001', '--fixture', FIXTURE],
      io({ calls }),
    );
    expect(cloud.code).toBe(1);
    expect(cloud.text).toBe('trial: fail\nurl: fail cloud\n');
    expect(cloud.text).not.toContain(ANON);
    expect(cloud.text).not.toContain('supabase.co');
    const staging = await runTrial(
      { ...base, SUPABASE_URL: 'http://127.0.0.1:3100' },
      ['--port', '3001'],
      io({ calls }),
    );
    expect(staging.text).toBe('trial: fail\nurl: fail staging\n');
    const production = await runTrial(
      { ...base, SUPABASE_URL: 'https://prod.example.com' },
      ['--port', '3001'],
      io({ calls }),
    );
    expect(production.text).toBe('trial: fail\nurl: fail production\n');
    expect(calls).toEqual([]);
    expect(classifySupabaseUrl('http://127.0.0.1:55322').reason).toBe('port');
    await expect(realFetch('https://api.x.ai/v1', {})).rejects.toThrow('fetch');
  });

  it('缺 key 只报名，不打印已有的值', async () => {
    const service = await runTrial(
      { SUPABASE_URL: 'http://127.0.0.1:55321', SUPABASE_ANON_KEY: ANON },
      ['--port', '3001'],
      io(),
    );
    expect(service.text).toBe('trial: fail\nmissing: SUPABASE_SERVICE_ROLE_KEY\n');
    expect(service.text).not.toContain(ANON);
    const model = await runTrial(
      { ...base, LLM_PROVIDER: 'xai', XAI_BASE_URL: FIXTURE },
      ['--port', '3001'],
      io(),
    );
    expect(model.text).toBe('trial: fail\nmissing: XAI_API_KEY\n');
    expect(model.text).not.toContain(SERVICE);
    const mock = await runTrial(
      { ...base, LLM_MODE: 'mock', LLM_PROVIDER: 'xai' },
      ['--port', '3001'],
      io(),
    );
    expect(mock.text).toBe('trial: fail\nmodel: fail mock\n');
  });

  it('强制关闭浏览器 MSW，并显式使用 dev、真实 OTP 和 supabase 仓库', async () => {
    const spawned: Spec[] = [];
    const result = await runTrial(
      { ...base, NEXT_PUBLIC_API_MOCKING: 'enabled', VERCEL_ENV: 'preview', LLM_MODE: 'mock' },
      ['--port', '3001', '--fixture', FIXTURE],
      io({ spawned }),
    );
    expect(result.code).toBe(0);
    expect(result.text).toContain('msw: off');
    expect(result.text).toContain('whitelist: ok 0');
    expect(result.text).toContain('supabase: 127.0.0.1:55321');
    expect(result.text).toContain('label: 合成结果，只验证接线');
    expect(result.text).not.toContain(ANON);
    expect(result.text).not.toContain('local-fixture');
    const child = spawned[0]?.env;
    expect(child?.NEXT_PUBLIC_API_MOCKING).toBe('');
    expect(child?.APP_ENV).toBe('dev');
    expect(child?.AUTH_USE_SUPABASE_OTP).toBe('true');
    expect(child?.PREP_REPO).toBe('supabase');
    expect(child?.PPT_REPO).toBe('supabase');
    expect(child?.LLM_MODE).toBeUndefined();
    expect(child?.XAI_BASE_URL).toBe(FIXTURE);
    expect(child?.VERCEL_ENV).toBeUndefined();
    expect(
      buildChildEnv({ NEXT_PUBLIC_API_MOCKING: 'enabled' }, { mode: 'fixture', upstream: FIXTURE })
        .APP_ENV,
    ).toBe('dev');
  });

  it('端口占用时退出，不 spawn，不杀进程', async () => {
    const kills: number[] = [];
    const spawned: Spec[] = [];
    const result = await runTrial(
      base,
      ['--port', '3001', '--fixture', FIXTURE],
      io({ spawned, kills, busy: true }),
    );
    expect(result.code).toBe(1);
    expect(result.text).toBe('trial: fail\nport: busy\n');
    expect(spawned).toEqual([]);
    expect(kills).toEqual([]);
    expect(fs.readFileSync(SCRIPT, 'utf8')).not.toMatch(/taskkill|Stop-Process/);
  });

  it('bridge 写入一次令牌，用假 grok 隐藏启动，claim 204 或 200 才成功', async () => {
    const root = path.join(path.resolve(__dirname, '../..'), 'test-results');
    fs.mkdirSync(root, { recursive: true });
    const dir = fs.mkdtempSync(path.join(root, 't81-07-'));
    const envPath = path.join(dir, 'bridge.env');
    const stub = path.join(dir, 'grok-stub.mjs');
    const token = 'bridge-token-secret-value';
    fs.writeFileSync(stub, 'process.stdout.write("stub-ok\\n");\n');
    expect(spawnSync(process.execPath, [stub], { encoding: 'utf8' }).stdout).toContain('stub-ok');
    const workers: Spec[] = [];
    const claims: { url: string; headers: Record<string, string> }[] = [];
    const pids: { worker: number }[] = [];
    let created = 0;
    const mint = () => {
      created += 1;
      return token;
    };
    const result = await runTrial(
      { ...base, GROK_BUILD_BIN: stub, EMBEDDING_PROVIDER: 'xai' },
      ['--port', '3001', '--bridge'],
      io({ workers, claims, pids, envPath, randomToken: mint }),
    );
    const saved = fs.readFileSync(envPath, 'utf8');
    const worker = workers[0];
    const got = [
      result.code,
      result.text.includes(token),
      result.text.includes('embedding: mock'),
      created,
      worker?.windowsHide,
      worker?.shell,
      worker?.env?.GROK_BUILD_BIN,
      worker?.env?.LLM_BRIDGE_URL,
      worker?.env?.BRIDGE_DEV_SLOTS,
      worker?.env?.LLM_PROVIDER,
      worker?.env?.EMBEDDING_PROVIDER,
      claims[0]?.headers.authorization,
      claims[0]?.headers['x-bridge-worker'],
      pids[0]?.worker,
    ].join('|');
    const want = [
      0,
      false,
      true,
      1,
      true,
      false,
      stub,
      'http://127.0.0.1:3001',
      '6',
      'bridge',
      'mock',
      `Bearer ${token}`,
      'trial-health',
      4343,
    ].join('|');
    expect(got).toBe(want);
    expect(String(worker?.args?.[0])).toMatch(/bridge-worker\\worker\.mjs$/);
    expect(worker?.env?.BRIDGE_WT_DIR).toBe('D:\\codeSpace\\BigModel\\laoji\\wt\\bridge-trial');
    expect(JSON.stringify(worker?.args)).not.toMatch(/grok\.exe|bridge-token/);
    expect(saved).toContain(`LLM_BRIDGE_TOKEN=${token}\nBRIDGE_DEV_SLOTS=6\n`);
    const again = await runTrial(
      { ...base, GROK_BUILD_BIN: stub },
      ['--bridge'],
      io({
        envPath,
        claimStatus: 200,
        randomToken: mint,
      }),
    );
    expect(again.code).toBe(0);
    expect(created).toBe(1);
    expect(fs.readFileSync(envPath, 'utf8')).toBe(saved);
    const kills: number[] = [];
    const missed = await runTrial(
      base,
      ['--bridge'],
      io({
        kills,
        envPath: path.join(dir, 'miss.env'),
        claimStatus: 500,
        randomToken: () => token,
      }),
    );
    expect(missed.text).toBe('trial: fail\nbridge: fail\n');
    expect(kills).toEqual([4343, 4242]);
    const blocked = await runTrial(base, ['--bridge'], io({ envPath: 'C:\\no\\bridge.env' }));
    expect(blocked.text).toBe('trial: fail\nenv: fail\n');
    const slots = path.join(dir, 'slots.env');
    fs.writeFileSync(slots, `LLM_BRIDGE_TOKEN=${token}\nBRIDGE_DEV_SLOTS=2\n`);
    const mock = await runTrial(
      { ...base, LLM_MODE: 'mock' },
      ['--bridge'],
      io({ envPath: slots }),
    );
    expect(mock.text).toBe('trial: fail\nmodel: fail mock\n');
    const custom = await runTrial(base, ['--bridge'], io({ envPath: slots }));
    expect(custom.text).toContain('slots: 2');
    const kept = stopTargets(
      { owner: 30012, next: 22, worker: 44 },
      {
        30012: 'D:\\a\\scripts\\local\\trial.mjs',
        22: 'D:\\a\\next\\dist\\bin\\next',
        44: 'grok.exe',
      },
    );
    expect(kept).toEqual([22]);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('bridge 丢掉子进程的云厂商地址和密钥，不改调用方环境', async () => {
    const root = path.join(path.resolve(__dirname, '../..'), 'test-results');
    fs.mkdirSync(root, { recursive: true });
    const dir = fs.mkdtempSync(path.join(root, 'fx-trial-'));
    const env = {
      ...base,
      OPENAI_BASE_URL: 'https://api.openai.com/v1',
      OPENAI_API_KEY: 'openai-secret-value',
      XAI_BASE_URL: 'https://api.x.ai/v1',
      XAI_API_KEY: 'xai-secret-value-ok',
      DEEPSEEK_BASE_URL: 'https://api.deepseek.com/v1',
      DEEPSEEK_API_KEY: 'deepseek-secret-value',
    };
    const before = JSON.stringify(env);
    const spawned: Spec[] = [];
    const workers: Spec[] = [];
    const result = await runTrial(env, ['--port', '3001', '--bridge'], io({
      spawned, workers, envPath: path.join(dir, 'bridge.env'), randomToken: () => 'bridge-token-secret-value',
    }));
    const names = ['OPENAI_BASE_URL', 'OPENAI_API_KEY', 'XAI_BASE_URL', 'XAI_API_KEY', 'DEEPSEEK_BASE_URL', 'DEEPSEEK_API_KEY'];
    const child = { ...spawned[0]?.env, ...workers[0]?.env };
    const leaked = names.filter((name) => child[name] !== undefined || result.text.includes(String(env[name as keyof typeof env])));
    expect([result.code, JSON.stringify(env) === before, leaked.join(',')].join('|')).toBe('0|true|');
    expect(spawned[0]?.env?.LLM_PROVIDER).toBe('bridge');
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('探测失败后最多再试两次，间隔 1 秒', async () => {
    const waits: number[] = [];
    let mail = 0;
    const pause = async (ms: number) => { waits.push(ms); };
    const once = await runTrial(base, ['--port', '3001', '--fixture', FIXTURE], {
      ...io(),
      pause,
      fetch: async (url: string) => {
        if (!url.includes(':55324')) return 200;
        mail += 1;
        if (mail === 1) throw new Error('down');
        return 200;
      },
    });
    const afterOnce = waits.length;
    const down = await runTrial(base, ['--port', '3001', '--fixture', FIXTURE], {
      ...io(),
      pause,
      fetch: async (url: string) => (url.includes(':55324') ? Promise.reject(new Error('down')) : 200),
    });
    expect([once.code, once.text.includes('mailpit: pass'), mail, afterOnce].join('|')).toBe('0|true|2|1');
    expect(down.code).toBe(1);
    expect(down.text).toContain('mailpit: fail');
    expect(down.text).toContain('auth: pass');
    expect(waits).toEqual([1000, 1000, 1000]);
  });

  it('启动器映射 API_URL，且 Stop 下不直接跑 npx supabase', () => {
    const text = fs.readFileSync(path.join(path.dirname(SCRIPT), 'laoji-trial.ps1'), 'utf8');
    const contAt = text.indexOf("ErrorActionPreference = 'Continue'");
    const callAt = text.indexOf("Invoke-NpxOrFail -Exe $sb -ArgLine 'start' -TimeoutSec 180 -Dir $cli");
    expect(text).toMatch(/API_URL = 'SUPABASE_URL'/);
    expect(text).toMatch(/ANON_KEY = 'SUPABASE_ANON_KEY'/);
    expect(text).toMatch(/SERVICE_ROLE_KEY = 'SUPABASE_SERVICE_ROLE_KEY'/);
    expect(text).toContain('inbucket');
    expect(text).not.toMatch(/^\s*&?\s*npx supabase\b/m);
    expect(text).not.toContain('2>$null');
    expect(contAt).toBeGreaterThan(text.indexOf("ErrorActionPreference = 'Stop'"));
    expect(callAt).toBeGreaterThan(contAt);
    expect(text.slice(contAt, callAt)).toContain('cmd.exe');
    expect(text.slice(callAt)).toContain("Invoke-NpxOrFail -Exe $sb -ArgLine 'status -o env' -Dir $cli");
    expect(text).not.toContain('npx supabase');
  });

  it('邀请写入只在本机校验通过后发生，已有行不进入 POST', async () => {
    let fetches = 0;
    const count = async () => {
      fetches += 1;
      return 201;
    };
    const blocked: [Record<string, string>, string][] = [
      [{ ...base, SUPABASE_URL: 'http://staging.example.com' }, 'staging'],
      [{ ...base, SUPABASE_URL: 'https://abc.supabase.co' }, 'cloud'],
      [{ ...base, SUPABASE_URL: 'http://127.0.0.1:55322' }, 'port'],
      [{ ...base, APP_ENV: 'production' }, 'production'],
    ];
    for (const [env, reason] of blocked) {
      const result = await runTrial(env, ['--invite', 'Owner@Example.com'], { ...io(), fetch: count });
      expect([result.code, result.text, result.text.includes(SERVICE)].join('|')).toBe(
        `1|trial: fail\nurl: fail ${reason}\n|false`,
      );
    }
    const root = path.join(path.resolve(__dirname, '../..'), 'test-results');
    fs.mkdirSync(root, { recursive: true });
    const dir = fs.mkdtempSync(path.join(root, 't8402-'));
    const envPath = path.join(dir, 'owners.env');
    fs.writeFileSync(envPath, 'TRIAL_OWNER_EMAILS=Keep@Example.com, New@Example.com\n');
    const dirty = await runTrial(
      { ...base, SUPABASE_URL: 'https://zz.supabase.co' },
      ['--port', '3001', '--fixture', FIXTURE],
      { ...io(), fetch: count, envPath },
    );
    expect([dirty.text, fetches].join('|')).toBe('trial: fail\nurl: fail cloud\n|0');
    const have = new Set(['keep@example.com']);
    const seen: { method?: string; prefer?: string; body?: string }[] = [];
    const fetch = async (
      _url: string,
      _headers?: unknown,
      init?: { method?: string; headers?: Record<string, string>; body?: string },
    ) => {
      seen.push({ method: init?.method, prefer: init?.headers?.prefer, body: init?.body });
      if (!init?.method) return 200;
      if (init.method === 'GET') {
        return { status: 200, text: JSON.stringify([...have].map((email) => ({ email }))) };
      }
      if (init.method === 'POST') {
        for (const row of JSON.parse(init.body ?? '[]') as { email: string }[]) have.add(row.email);
        return 201;
      }
      return 500;
    };
    const started = await runTrial(base, ['--port', '3001', '--fixture', FIXTURE], { ...io(), fetch, envPath });
    const again = await runTrial(base, ['--port', '3001', '--fixture', FIXTURE], { ...io(), fetch, envPath });
    const posts = seen.filter((row) => row.method === 'POST');
    expect([started.code, again.code].join('|')).toBe('0|0');
    expect(started.text).toContain('whitelist: ok 2\nk***@example.com\nn***@example.com');
    expect(started.text).not.toContain('keep@example.com');
    expect(again.text).not.toContain('new@example.com');
    expect(posts.map((row) => row.body).join('|')).toBe(
      JSON.stringify([{ email: 'new@example.com', note: 'trial-owner' }]),
    );
    expect(posts.every((row) => String(row.prefer).includes('ignore-duplicates'))).toBe(true);
    expect(seen.some((row) => row.method === 'PATCH' || row.method === 'PUT')).toBe(false);
    const invite = await runTrial(base, ['--invite', ' New@Example.com '], { ...io(), fetch });
    const added = await runTrial(base, ['--invite', 'Fresh@Example.com'], { ...io(), fetch });
    expect(invite.code).toBe(0);
    expect(invite.text).not.toContain('new@example.com');
    expect(added.text).toContain('f***@example.com');
    expect(seen.filter((row) => row.body?.includes('trial-invite')).map((row) => row.body)).toEqual([
      JSON.stringify([{ email: 'fresh@example.com', note: 'trial-invite' }]),
    ]);
    const listed = await runTrial(base, ['--invite-list'], {
      ...io(),
      fetch: async (_url: string, _headers?: unknown, init?: { method?: string }) =>
        init?.method === 'GET'
          ? { status: 200, text: JSON.stringify([{ email: 'owner@example.com' }]) }
          : 500,
    });
    expect(listed.text).toContain('whitelist: ok 1\no***@example.com');
    expect(listed.text).not.toContain('owner@example.com');
    const bad = await runTrial(base, ['--invite', 'not-an-email'], { ...io(), fetch: count });
    expect([bad.text, fetches].join('|')).toBe('trial: fail\ninvite: fail\n|0');
    expect((await runTrial(base, ['--uninvite', 'a@example.com'], io())).text).toBe(
      'trial: fail\nargs: fail\n',
    );
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
