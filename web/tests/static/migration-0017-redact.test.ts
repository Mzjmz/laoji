/**
 * 0017 只加 job_card.redact_status / redact_fail_reason。不连库。
 * down 删掉 up 加上的约束和两列。check 只有 ok / failed，没有 pending。
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const UP = path.resolve(__dirname, '../../../supabase/migrations/0017_job_card_redact_status.sql');
const DOWN = path.resolve(
  __dirname,
  '../../../supabase/migrations/down/0017_job_card_redact_status.down.sql',
);

function sql(file: string): string {
  return fs.readFileSync(file, 'utf8').replace(/--[^\n]*/g, '');
}

describe('0017 job_card redact columns', () => {
  const up = sql(UP);
  const down = sql(DOWN);
  const upText = fs.readFileSync(UP, 'utf8');
  const downText = fs.readFileSync(DOWN, 'utf8');

  it('up 加两列和命名 check，取值只有 ok 与 failed', () => {
    expect(upText).toMatch(/任务:\s*Q27-10/);
    expect(upText).toMatch(/作者:\s*opcs-后端开发/);
    expect(upText).toMatch(/日期:\s*2026-10-28/);
    expect(up).toMatch(/add column if not exists redact_status text/i);
    expect(up).toMatch(/add column if not exists redact_fail_reason text/i);
    expect(up).toMatch(/add constraint job_card_redact_status_chk/i);
    expect(up).toMatch(/check \(redact_status in \('ok', 'failed'\)\)/i);
    expect(up).not.toMatch(/'pending'/);
    expect(up).not.toMatch(/j14_free_regen_used/i);
    expect(up).not.toMatch(/create table/i);
  });

  it('down 先删约束再删两列，与 up 互为反向', () => {
    expect(downText).toMatch(/任务:\s*Q27-10/);
    expect(downText).toMatch(/作者:\s*opcs-后端开发/);
    expect(downText).toMatch(/日期:\s*2026-10-28/);
    const constraint = down.search(/drop constraint if exists job_card_redact_status_chk/i);
    const reason = down.search(/drop column if exists redact_fail_reason/i);
    const status = down.search(/drop column if exists redact_status/i);
    expect(constraint).toBeGreaterThanOrEqual(0);
    expect(reason).toBeGreaterThan(constraint);
    expect(status).toBeGreaterThan(constraint);
    expect(down).not.toMatch(/add column/i);
    expect(down).not.toMatch(/j14_free_regen_used/i);
    for (const column of ['redact_status', 'redact_fail_reason']) {
      expect(up).toMatch(new RegExp(`add column if not exists ${column}\\b`, 'i'));
      expect(down).toMatch(new RegExp(`drop column if exists ${column}\\b`, 'i'));
    }
    expect(up).toMatch(/job_card_redact_status_chk/);
    expect(down).toMatch(/drop constraint if exists job_card_redact_status_chk/i);
  });
});
