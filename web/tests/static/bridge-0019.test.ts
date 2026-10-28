import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(__dirname, '../../..');
function read(name: string): string {
  return fs.readFileSync(path.join(root, name), 'utf8');
}
function code(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--.*$/gm, ' ')
    .toLowerCase();
}

describe('0019 bridge_job', () => {
  it('启用 RLS，不建策略，租约默认 120 秒，attempts 默认 3，回滚与 0018 占位同在', () => {
    const up = read('supabase/migrations/0019_bridge_job.sql');
    const body = code(up);
    expect(body).toContain('enable row level security');
    expect(body).not.toContain('create policy');
    expect(up).not.toMatch(/create\s+policy/i);
    expect(body).toContain('for update skip locked');
    expect(body).toMatch(/lease_seconds int default 120/);
    expect(body).toMatch(/max_attempts int default 3/);
    expect(body).toContain('revoke all on bridge_job from public, anon, authenticated');
    expect(body).toContain("'timeout'");
    expect(body).toContain("'max_attempts'");
    expect(body).toContain("interval '24 hours'");
    expect(body).toContain('attempts >= 3');
    const down = code(read('supabase/migrations/down/0019_bridge_job.down.sql'));
    expect(down).toContain('drop function if exists bridge_claim(text, int, int)');
    expect(down).toContain('drop table if exists bridge_job');
    expect(down).not.toContain('create table');
    const lines = read('supabase/migrations/0018_placeholder.sql')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    expect(lines[0]?.startsWith('--')).toBe(true);
    expect(lines[1]).toBe('select 1;');
    expect(lines).toHaveLength(2);
  });
});
