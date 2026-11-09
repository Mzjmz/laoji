import { describe, expect, it } from 'vitest';
import { assertApi, dbContainer, gate, mailpitUrl } from '../db/local';

describe('tests/db stack env', () => {
  it('拒绝 55321-55324 与共享库，只接受门禁端口', () => {
    delete process.env.MAILPIT_URL;
    delete process.env.GATE_DB_CONTAINER;
    delete process.env.DB_URL;
    for (const port of [55321, 55322, 55323, 55324]) {
      expect(() => assertApi(`http://127.0.0.1:${port}`)).toThrow(/refuse port/);
    }
    assertApi('http://127.0.0.1:56100');
    expect(() => assertApi('https://example.supabase.co')).toThrow(/refuse host/);
    expect(() => mailpitUrl('http://127.0.0.1:56110')).toThrow(/refuse mail/);
    expect(() => dbContainer('http://127.0.0.1:56110')).toThrow(/refuse db/);
    process.env.MAILPIT_URL = 'http://127.0.0.1:56111';
    process.env.GATE_DB_CONTAINER = 'supabase_db_laoji';
    expect(() => dbContainer('http://127.0.0.1:56110')).toThrow(/refuse container/);
    process.env.GATE_DB_CONTAINER = 'supabase_db_gate-selftest2';
    expect(mailpitUrl('http://127.0.0.1:56110')).toBe('http://127.0.0.1:56111');
    expect(dbContainer('http://127.0.0.1:56110')).toBe('supabase_db_gate-selftest2');
    process.env.MAILPIT_URL = 'http://127.0.0.1:55324';
    expect(() => mailpitUrl('http://127.0.0.1:56110')).toThrow(/refuse/);
    delete process.env.GATE_DB_CONTAINER;
    process.env.DB_URL = 'postgresql://postgres@127.0.0.1:55322/postgres';
    expect(() => dbContainer('http://127.0.0.1:56110')).toThrow(/refuse/);
    process.env.DB_URL = 'postgresql://postgres@127.0.0.1:54329/laoji_test';
    expect(() => dbContainer('http://127.0.0.1:56110')).toThrow(/refuse db/);
    delete process.env.MAILPIT_URL;
    delete process.env.DB_URL;
    process.env.SUPABASE_URL = 'http://127.0.0.1:55321';
    process.env.SUPABASE_ANON_KEY = 'x';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'x';
    expect(() => gate()).toThrow(/refuse port/);
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_ANON_KEY;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  });

  it('缺 SUPABASE_URL/.env.gate 时硬失败，禁止跳过空跑', () => {
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_ANON_KEY;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    expect(() => gate()).toThrow(/refuse env/);
    process.env.SUPABASE_URL = 'http://127.0.0.1:56100';
    expect(() => gate()).toThrow(/refuse env/);
    process.env.SUPABASE_ANON_KEY = 'x';
    expect(() => gate()).toThrow(/refuse env/);
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'x';
    expect(gate().db?.url).toBe('http://127.0.0.1:56100');
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_ANON_KEY;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  });
});
