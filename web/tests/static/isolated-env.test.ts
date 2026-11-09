import { describe, expect, it } from 'vitest';
import {
  applyIsolatedGate,
  assertApiUrl,
  assertGateContainer,
  assertIsolatedEndpoint,
  loadIsolatedGate,
  resolveIsolatedGate,
} from '../../e2e-local/isolated-env';

const file = [
  'API_URL=http://127.0.0.1:56100',
  'ANON_KEY=anon',
  'SERVICE_ROLE_KEY=service',
  'MAILPIT_URL=http://127.0.0.1:56111',
  'GATE_DB_CONTAINER=supabase_db_gate-selftest2',
  'DB_URL=postgresql://postgres@127.0.0.1:56112/postgres',
  'DB_PORT=56112',
].join('\n');

describe('隔离门禁端口', () => {
  it('56100 与显式隔离的 54329 通过，试用端口和云主机失败', () => {
    expect(assertIsolatedEndpoint('http://127.0.0.1:56100').port).toBe(56100);
    expect(assertIsolatedEndpoint('http://localhost:56999').port).toBe(56999);
    const slot = assertIsolatedEndpoint('postgresql://postgres@127.0.0.1:54329/gate_slot', {
      isolated: true,
    });
    expect(slot.port).toBe(54329);
    expect(slot.dbName).toBe('gate_slot');
    expect(
      assertIsolatedEndpoint('http://127.0.0.1:54329/gate-slot', { isolated: true }).dbName,
    ).toBe('gate-slot');
    for (const port of [55321, 55322, 55323, 55324, 56099, 57000]) {
      expect(() => assertIsolatedEndpoint(`http://127.0.0.1:${port}`)).toThrow(/refuse port/);
    }
    expect(() => assertIsolatedEndpoint('https://example.supabase.co')).toThrow(/refuse host/);
    expect(() => assertIsolatedEndpoint('http://127.0.0.1:54329/gate_slot')).toThrow(/refuse port/);
    expect(() =>
      assertIsolatedEndpoint('postgresql://postgres@127.0.0.1:54329/laoji_test', {
        isolated: true,
      }),
    ).toThrow(/refuse port/);
    for (const name of ['supabase_db_laoji', 'supabase_kong_laoji', 'supabase_auth_laoji']) {
      expect(() => assertGateContainer(name)).toThrow(/refuse container/);
    }
    expect(assertGateContainer('supabase_db_gate-selftest2')).toBe('supabase_db_gate-selftest2');
  });

  it('环境与 .env.gate 只接受隔离目标，试用地址不能回退', () => {
    const gate = resolveIsolatedGate({}, file);
    expect(gate.apiPort).toBe(56100);
    expect(gate.mailPort).toBe(56111);
    expect(gate.dbPort).toBe(56112);
    expect(gate.dbContainer).toBe('supabase_db_gate-selftest2');
    const env = {
      GATE_API_URL: 'http://127.0.0.1:56150',
      ANON_KEY: 'anon',
      SERVICE_ROLE_KEY: 'service',
      MAILPIT_URL: 'http://127.0.0.1:56151',
    };
    expect(resolveIsolatedGate(env, file).apiPort).toBe(56150);
    expect(() => resolveIsolatedGate({ SUPABASE_URL: 'http://127.0.0.1:55321' }, file)).toThrow(
      /refuse port/,
    );
    expect(() => resolveIsolatedGate({}, file.replace('56100', '55321'))).toThrow(/refuse port/);
    expect(() =>
      resolveIsolatedGate(
        {
          ...env,
          GATE_DB_CONTAINER: 'supabase_kong_laoji',
        },
        file,
      ),
    ).toThrow(/refuse container/);
    expect(() => resolveIsolatedGate({})).toThrow(/isolated gate env missing/);
    expect(() =>
      resolveIsolatedGate({
        SUPABASE_URL: 'http://127.0.0.1:56100',
        ANON_KEY: 'anon',
        SERVICE_ROLE_KEY: 'service',
      }),
    ).toThrow(/refuse mail/);
    const slot = resolveIsolatedGate({
      ISOLATED_DB: '1',
      SUPABASE_URL: 'http://127.0.0.1:56100',
      ANON_KEY: 'anon',
      SERVICE_ROLE_KEY: 'service',
      MAILPIT_URL: 'http://127.0.0.1:56111',
      DB_URL: 'postgresql://postgres@127.0.0.1:54329/gate_slot',
    });
    expect(slot.dbPort).toBe(54329);
    const apiOnSlot = {
      ISOLATED_DB: '1',
      SUPABASE_URL: 'http://127.0.0.1:54329',
      ANON_KEY: 'anon',
      SERVICE_ROLE_KEY: 'service',
      MAILPIT_URL: 'http://127.0.0.1:56111',
      DB_URL: 'postgresql://postgres@127.0.0.1:54329/gate_slot',
    };
    expect(resolveIsolatedGate(apiOnSlot).apiPort).toBe(54329);
    expect(assertApiUrl('http://127.0.0.1:54329', apiOnSlot)).toBe('http://127.0.0.1:54329');
    expect(() => assertApiUrl('http://127.0.0.1:55321', apiOnSlot)).toThrow(/refuse port/);
    const appliedEnv: Record<string, string | undefined> = { ...env };
    const applied = applyIsolatedGate(appliedEnv);
    expect(applied.anon).toBe('anon');
    expect(appliedEnv.SUPABASE_URL).toBe('http://127.0.0.1:56150');
    expect(appliedEnv.SUPABASE_ANON_KEY).toBe('anon');
    expect(appliedEnv.MAILPIT_URL).toBe('http://127.0.0.1:56151');
    expect(() => loadIsolatedGate({ GATE_ENV_FILE: 'C:\\tmp\\.env.local' })).toThrow(
      /refuse env file/,
    );
    expect(() => loadIsolatedGate({ GATE_ENV_FILE: 'C:\\tmp\\.env.development.local' })).toThrow(
      /refuse env file/,
    );
  });
});
