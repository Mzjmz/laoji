import { describe, expect, it } from 'vitest';
import { BOSS_BASELINE, assertReadOnly, readSql, reportFromPsql } from '../../e2e-local/acc-cleanup-list.mjs';

const WRITE = /\b(insert|update|delete|drop|truncate|alter|create|grant|revoke|copy|call|merge|execute)\b/i;
const bossIds = Array.from({ length: 17 }, (_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`);
const JOB = '00000000-0000-4000-8000-000000000099';
const T0 = '2026-11-09T10:00:00Z';
const counts = Object.entries(BOSS_BASELINE).filter(([key]) => key !== 'bridge_jobs').map(([key, value]) => `bcount|${key}|${value}`);
const stdout = (patch: { status?: string; at?: string; open?: string; extra?: string } = {}) => [
  ...counts, ...bossIds.map((id) => `bridge_id|${id}`), `bridge_id|${JOB}`,
  `bridge|${JOB}|${patch.status ?? 'succeeded'}|${patch.at ?? T0}`, `open|${patch.open ?? '0'}`,
  'prefix|auth|1', 'prefix|profile|1', patch.extra ?? '',
].join('\n');
const ctx = () => ({
  phase: 'list' as const, jobIds: [JOB], windowStart: T0, windowEnd: T0,
  snapshot: { counts: { categories: 7, spaces: 2, conversations: 5, events: 3, llm_call_log: 6, quota_usage: 1 }, bridgeJobIds: bossIds },
});

describe('acc-cleanup-list', () => {
  it('prints a safe list for one terminal job inside the window', () => {
    const report = reportFromPsql(stdout(), ctx());
    expect(report.safe).toBe(true); expect(report.text).toContain('verdict: SAFE'); expect(report.text).toContain('action: none');
    expect(report.text).toContain('step 1'); expect(report.text).toContain('step 5'); expect(report.text).not.toMatch(/\bdelete\b/i);
  });
  it('marks NOT SAFE when the worker is not idle', () => {
    const report = reportFromPsql(stdout({ open: '1' }), ctx());
    expect(report.safe).toBe(false); expect(report.text).toContain('NOT SAFE'); expect(report.text).toContain('worker not idle'); expect(report.text).not.toMatch(/\bdelete\b/i);
  });
  it('marks NOT SAFE on an extra bridge id or a job outside the window', () => {
    expect(reportFromPsql(stdout({ extra: 'bridge_id|00000000-0000-4000-8000-000000000088' }), ctx()).text).toContain('bridge diff mismatch');
    expect(reportFromPsql(stdout({ at: '2020-01-01T00:00:00Z' }), ctx()).text).toContain(`window ${JOB}`);
  });
  it('builds read-only sql and refuses a temp-account boss email', () => {
    const sql = readSql('boss@example.test', [JOB]);
    assertReadOnly(sql);
    expect(sql.startsWith('set default_transaction_read_only = on;\n')).toBe(true);
    expect(sql).toContain('\nrollback;\n');
    expect(sql).not.toMatch(WRITE);
    expect(() => readSql('acc-e2e-1-a@example.test', [])).toThrow(/boss email refused/);
    expect(() => readSql('not an email', [])).toThrow(/boss email refused/);
  });
});
