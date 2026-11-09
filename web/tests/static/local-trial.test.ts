import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildChildEnv,
  classifySupabaseUrl,
  realFetch,
  runTrial,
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

type Spec = { port: string; env: NodeJS.ProcessEnv };

function io(bag: { calls?: string[]; spawned?: Spec[]; kills?: number[]; busy?: boolean } = {}) {
  return {
    fetch: async (url: string) => {
      bag.calls?.push(url);
      return 200;
    },
    portBusy: async () => bag.busy === true,
    spawn: (spec: Spec) => {
      bag.spawned?.push(spec);
      return {
        pid: 4242,
        kill() {
          bag.kills?.push(4242);
        },
      };
    },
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
    expect(fs.readFileSync(SCRIPT, 'utf8')).not.toMatch(/taskkill|Stop-Process|process\.kill/);
  });
});
