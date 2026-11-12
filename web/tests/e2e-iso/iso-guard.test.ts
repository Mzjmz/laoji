/** 只测 iso-guard 纯函数。不 import Playwright，不读 .env.gate，不连网。 */
import { describe, expect, it } from 'vitest';
import {
  assertGateEnvFile,
  assertIsoEnvBag,
  assertIsoPort,
  assertIsoUrl,
  assertNoTrialDocker,
} from '../../e2e-local/iso-guard';

function rejectBoth(port: number, flags?: { isolatedDb?: boolean }): void {
  expect(() => assertIsoPort(port, 'gate', flags)).toThrow(/refuse port/);
  expect(() => assertIsoPort(port, 'app', flags)).toThrow(/refuse port/);
  expect(() => assertIsoUrl(`http://127.0.0.1:${port}/`, 'gate', flags)).toThrow(/refuse port/);
  expect(() => assertIsoUrl(`http://localhost:${port}/`, 'app', flags)).toThrow(/refuse port/);
}

describe('iso-guard', () => {
  it('拒绝 3001', () => {
    rejectBoth(3001);
    expect(() => assertIsoEnvBag({ SUPABASE_URL: 'http://127.0.0.1:3001/' })).toThrow(/refuse port/);
  });

  it('拒绝试用端口基准加 1', () => {
    rejectBoth(55_320 + 1);
  });

  it('拒绝试用端口基准加 2', () => {
    rejectBoth(55_320 + 2);
  });

  it('拒绝试用端口基准加 3', () => {
    rejectBoth(55_320 + 3);
  });

  it('拒绝试用端口基准加 4', () => {
    rejectBoth(55_320 + 4);
  });

  it('拒绝 54329，包括 ISOLATED_DB=1', () => {
    rejectBoth(54329);
    rejectBoth(54329, { isolatedDb: true });
    const flags = { isolatedDb: true };
    expect(() => assertIsoUrl('postgresql://postgres@127.0.0.1:54329/gate_slot', 'gate', flags)).toThrow(/refuse port/);
    expect(() => assertIsoEnvBag({
      ISOLATED_DB: '1',
      API_URL: 'http://127.0.0.1:54329',
      DB_URL: 'postgresql://postgres@127.0.0.1:54329/gate_ux93',
      DB_PORT: '54329',
      MAILPIT_URL: 'http://127.0.0.1:54329',
    }, flags)).toThrow(/refuse port/);
  });

  it('拒绝 docker exec supabase_db_laoji', () => {
    expect(() => assertNoTrialDocker('docker exec supabase_db_laoji')).toThrow(/refuse trial container/);
    expect(() => assertNoTrialDocker('docker exec supabase_db_laoji psql')).toThrow(/refuse trial container/);
    expect(() => assertNoTrialDocker('supabase_db_laoji')).toThrow(/refuse trial container/);
  });

  it('拒绝试用容器 supabase_kong_laoji', () => {
    expect(() => assertNoTrialDocker('supabase_kong_laoji')).toThrow(/refuse trial container/);
    expect(() => assertNoTrialDocker('docker exec supabase_kong_laoji')).toThrow(/refuse trial container/);
  });

  it('拒绝试用容器 supabase_auth_laoji', () => {
    expect(() => assertNoTrialDocker('supabase_auth_laoji')).toThrow(/refuse trial container/);
    expect(() => assertNoTrialDocker('docker exec supabase_auth_laoji')).toThrow(/refuse trial container/);
  });

  it('放行 56100–56999 的 loopback 门禁', () => {
    expect(assertIsoUrl('http://127.0.0.1:56100', 'gate')).toEqual({ host: '127.0.0.1', port: 56100 });
    expect(assertIsoUrl('http://localhost:56999/', 'gate').port).toBe(56999);
    expect(assertIsoUrl('http://[::1]:56123/', 'gate')).toEqual({ host: '::1', port: 56123 });
    expect(assertIsoUrl('postgresql://postgres:postgres@127.0.0.1:56112/postgres', 'gate').port).toBe(56112);
    expect(assertIsoUrl('postgresql://postgres@[::1]:56150/postgres', 'gate')).toEqual({ host: '::1', port: 56150 });
  });

  it('放行应用与夹具端口 3693、3694、3695', () => {
    expect(assertIsoUrl('http://127.0.0.1:3693/knowledge', 'app').port).toBe(3693);
    expect(assertIsoUrl('http://localhost:3694/health', 'app').port).toBe(3694);
    expect(assertIsoUrl('http://[::1]:3695/login', 'app').port).toBe(3695);
  });

  it('拒绝其他应用端口和非 loopback', () => {
    for (const port of [3474, 3475, 38105, 38108, 3643]) {
      expect(() => assertIsoPort(port, 'app')).toThrow(/refuse port/);
    }
    expect(() => assertIsoUrl('http://10.1.1.1:56100/', 'gate')).toThrow(/refuse host/);
    expect(() => assertIsoUrl('http://0.0.0.0:3693/', 'app')).toThrow(/refuse host/);
    expect(() => assertIsoPort(56100, 'app')).toThrow(/refuse port/);
    expect(() => assertIsoPort(3693, 'gate')).toThrow(/refuse port/);
  });

  it('GATE_ENV_FILE 只接受 .env.gate', () => {
    const gateFile = 'D:/codeSpace/BigModel/laoji/tmp/gate-isodb/ux93-e2e/.env.gate';
    expect(assertGateEnvFile(gateFile)).toBe(gateFile);
    expect(() => assertGateEnvFile('web/.env.local')).toThrow(/refuse env file/);
    expect(() => assertGateEnvFile('')).toThrow(/refuse env file/);
    expect(() => assertGateEnvFile('D:/tmp/.env.local/.env.gate')).toThrow(/refuse env file/);
  });

  it('放行隔离门禁环境袋与 gate 容器', () => {
    expect(() => assertIsoEnvBag({
      GATE_ENV_FILE: 'D:/codeSpace/BigModel/laoji/tmp/gate-isodb/ux93-e2e/.env.gate',
      API_URL: 'http://127.0.0.1:56100',
      MAILPIT_URL: 'http://127.0.0.1:56111',
      DB_URL: 'postgresql://postgres:postgres@127.0.0.1:56112/postgres',
      DB_PORT: '56112',
      GATE_DB_CONTAINER: 'supabase_db_gate-ux93-e2e',
      T81_FIXTURE_ORIGIN: 'http://127.0.0.1:3694',
      ISO_APP_ORIGIN: 'http://127.0.0.1:3695',
    }, {}, true)).not.toThrow();
    expect(() => assertNoTrialDocker('docker exec supabase_db_gate-ux93-e2e psql')).not.toThrow();
  });
});
