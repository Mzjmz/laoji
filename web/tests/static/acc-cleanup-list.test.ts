import { describe, expect, it } from 'vitest';
import { USAGE, baselineFromSnapshot, assertReadOnly, assertSnapshotNew, readSql, reportFromPsql, snapshotBody, takenAtOrderReason, writeSnapshot } from '../../e2e-local/acc-cleanup-list.mjs';

const WRITE = /\b(insert|update|delete|drop|truncate|alter|create|grant|revoke|copy|call|merge|execute)\b/i;
/** Deliberately NOT the old hard-coded 7/5/17 — baseline must follow the run-start snapshot. */
const snapCounts = { categories: 99, spaces: 11, conversations: 42, events: 3, llm_call_log: 8, quota_usage: 2 };
const bossIds = Array.from({ length: 23 }, (_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`);
const JOB = '00000000-0000-4000-8000-000000000099';
const T0 = '2026-11-09T10:00:00Z';
const EARLY = '2026-11-09T09:00:00Z';
const stdout = (patch: { status?: string; at?: string; open?: string; extra?: string; counts?: Record<string, number> } = {}) => {
  const c = patch.counts ?? snapCounts;
  const lines = Object.entries(c).map(([key, value]) => `bcount|${key}|${value}`);
  return [
    ...lines, ...bossIds.map((id) => `bridge_id|${id}`), `bridge_id|${JOB}`,
    `bridge|${JOB}|${patch.status ?? 'succeeded'}|${patch.at ?? T0}`, `open|${patch.open ?? '0'}`,
    'prefix|auth|1', 'prefix|profile|1', patch.extra ?? '',
  ].join('\n');
};
const ctx = (over: { takenAt?: string | null; phase?: 'list' | 'verify'; windowStart?: string } = {}) => ({
  phase: over.phase ?? ('list' as const), jobIds: [JOB], windowStart: over.windowStart ?? T0, windowEnd: T0,
  snapshot: {
    counts: { ...snapCounts }, bridgeJobIds: bossIds,
    ...('takenAt' in over ? (over.takenAt ? { takenAt: over.takenAt } : {}) : { takenAt: EARLY }),
  },
});

describe('acc-cleanup-list', () => {
  it('derives baseline from the run-start snapshot, not hard-coded boss counts', () => {
    const baseline = baselineFromSnapshot(ctx().snapshot);
    expect(baseline.categories).toBe(99);
    expect(baseline.conversations).toBe(42);
    expect(baseline.bridge_jobs).toBe(23);
    expect(baseline).not.toMatchObject({ categories: 7, conversations: 5, bridge_jobs: 17 });
  });
  it('prints a safe list for one terminal job inside the window', () => {
    const report = reportFromPsql(stdout(), ctx());
    expect(report.safe).toBe(true); expect(report.text).toContain('verdict: SAFE'); expect(report.text).toContain('action: none');
    expect(report.text).toContain('baseline bridge_jobs 23'); expect(report.text).toContain('boss categories live 99');
    expect(report.text).not.toMatch(/\bdelete\b/i);
  });
  it('marks NOT SAFE when the worker is not idle', () => {
    const report = reportFromPsql(stdout({ open: '1' }), ctx());
    expect(report.safe).toBe(false); expect(report.text).toContain('NOT SAFE'); expect(report.text).toContain('worker not idle'); expect(report.text).not.toMatch(/\bdelete\b/i);
  });
  it('marks NOT SAFE when live boss counts drift from the run-start snapshot', () => {
    const report = reportFromPsql(stdout({ counts: { ...snapCounts, categories: 100 } }), ctx());
    expect(report.safe).toBe(false);
    expect(report.text).toContain('boss categories');
  });
  it('marks NOT SAFE on an extra bridge id or a job outside the window', () => {
    expect(reportFromPsql(stdout({ extra: 'bridge_id|00000000-0000-4000-8000-000000000088' }), ctx()).text).toContain('bridge diff mismatch');
    expect(reportFromPsql(stdout({ at: '2020-01-01T00:00:00Z' }), ctx()).text).toContain(`window ${JOB}`);
  });
  it('refuses to overwrite an existing snapshot file', () => {
    expect(() => assertSnapshotNew('acc-e2e-snapshot.json', () => true)).toThrow(/snapshot exists; refuse overwrite/);
    const writes: string[] = [];
    const blocked = { existsSync: () => true, writeFileSync: (file: string) => { writes.push(file); } };
    expect(() => writeSnapshot('acc-e2e-snapshot.json', '{}\n', blocked)).toThrow(/snapshot exists; refuse overwrite/);
    expect(writes).toEqual([]);
    const raced = {
      existsSync: () => false,
      writeFileSync: () => { throw Object.assign(new Error('exists'), { code: 'EEXIST' }); },
    };
    expect(() => writeSnapshot('acc-e2e-snapshot.json', '{}\n', raced)).toThrow(/snapshot exists; refuse overwrite/);
  });
  it('writes takenAt into a new snapshot', () => {
    let written = '';
    let flag = '';
    const io = {
      existsSync: () => false,
      writeFileSync: (_file: string, body: string, options?: { flag?: string }) => { written = body; flag = options?.flag ?? ''; },
    };
    const body = snapshotBody({ counts: snapCounts, bridgeIds: bossIds }, '2026-11-09T09:00:00.000Z');
    writeSnapshot('acc-e2e-snapshot.json', body, io);
    expect(flag).toBe('wx');
    const doc = JSON.parse(written) as { takenAt: string; bridgeTotal: number; counts: Record<string, number>; bridgeJobIds: string[] };
    expect(doc.takenAt).toBe('2026-11-09T09:00:00.000Z');
    expect(doc.bridgeTotal).toBe(bossIds.length);
    expect(doc.bridgeJobIds).toEqual(bossIds);
    expect(doc.counts.categories).toBe(99);
    expect(() => snapshotBody({ counts: snapCounts, bridgeIds: [] }, '')).toThrow(/takenAt required/);
    expect(() => snapshotBody({ counts: snapCounts, bridgeIds: [] }, 'not-a-date')).toThrow(/takenAt required/);
  });
  it('requires takenAt <= jobs.startedAt on list and verify', () => {
    expect(takenAtOrderReason({ takenAt: EARLY }, T0)).toBe('');
    expect(takenAtOrderReason({ takenAt: T0 }, T0)).toBe('');
    expect(takenAtOrderReason({ takenAt: '2026-11-09T10:00:00.000Z' }, T0)).toBe('');
    expect(takenAtOrderReason({}, T0)).toBe('snapshot takenAt missing');
    expect(takenAtOrderReason({ takenAt: 'not-a-date' }, T0)).toBe('snapshot takenAt missing');
    expect(takenAtOrderReason({ takenAt: '2026-11-09T10:00:00.001Z' }, T0)).toBe('snapshot takenAt after jobs.startedAt');
    expect(reportFromPsql(stdout(), ctx({ takenAt: T0 })).safe).toBe(true);
    expect(reportFromPsql(stdout(), ctx()).text).toContain(`snapshot takenAt ${EARLY} jobs.startedAt ${T0}`);
    for (const phase of ['list', 'verify'] as const) {
      const late = reportFromPsql(stdout(), ctx({ phase, takenAt: '2026-11-09T11:00:00Z' }));
      expect(late.safe).toBe(false);
      expect(late.text).toContain('verdict: NOT SAFE');
      expect(late.text).toContain('snapshot takenAt after jobs.startedAt');
      expect(late.text).toContain('action: none');
      expect(late.text).not.toMatch(/\bdelete\b/i);
      const missing = reportFromPsql(stdout(), ctx({ phase, takenAt: null }));
      expect(missing.safe).toBe(false);
      expect(missing.text).toContain('snapshot takenAt missing');
      expect(missing.text).toContain('action: none');
      expect(missing.text).not.toMatch(/\bdelete\b/i);
    }
  });
  it('documents boss activity during the acceptance window as NOT SAFE, not a delete', () => {
    expect(USAGE).toContain('refuses to overwrite');
    expect(USAGE).toContain('takenAt <= jobs.startedAt');
    expect(USAGE).toContain('NOT SAFE by design');
    expect(USAGE).toContain("don't delete, report separately");
    const drifted = reportFromPsql(stdout({ counts: { ...snapCounts, spaces: 12 } }), ctx());
    expect(drifted.safe).toBe(false);
    expect(drifted.text).toContain('boss spaces');
    expect(drifted.text).toContain('action: none');
    expect(drifted.text).not.toMatch(/\bdelete\b/i);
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