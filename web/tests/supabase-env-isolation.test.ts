import { describe, expect, it } from 'vitest';

describe('默认套件忽略 SUPABASE_*', () => {
  it('进程里没有 SUPABASE_URL、SUPABASE_ANON_KEY、SUPABASE_SERVICE_ROLE_KEY', () => {
    expect(process.env.SUPABASE_URL).toBeUndefined();
    expect(process.env.SUPABASE_ANON_KEY).toBeUndefined();
    expect(process.env.SUPABASE_SERVICE_ROLE_KEY).toBeUndefined();
  });
});
