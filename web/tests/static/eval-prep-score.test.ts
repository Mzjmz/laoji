/**
 * 岗位准备评测夹具。固定输出，不调用模型，样本全是虚构岗位与知识库。
 * 附录里仍标人工、真实模型的两条不在本文件写编号，避免 trace 把夹具当成已自动化。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '../../..');
const PREP = path.join(ROOT, 'eval/prep');

type JsonRow = Record<string, unknown> & { id?: string };

type FabHit = { id: string; reason: string };
type FabReport = {
  cases: number;
  quotes: number;
  unsupported_quotes: FabHit[];
  forbidden_hits: { id: string; phrase: string }[];
  ungrounded_levels: { id: string }[];
  format_errors: { reason: string }[];
  dataset_errors: { reason: string }[];
  fabrication_count: number;
  pass: boolean;
};

type ConRow = { id: string; scores: number[]; range: number; within: boolean };
type ConReport = {
  groups: number;
  runs: number;
  range_limit: number;
  threshold: number;
  within: number;
  ratio: number;
  pass: boolean;
  format_errors: { id?: string; reason: string }[];
  dataset_errors: { reason: string }[];
  rows: ConRow[];
};

function readJsonl(rel: string): JsonRow[] {
  const text = fs.readFileSync(path.join(PREP, rel), 'utf8');
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as JsonRow);
}

function runScore(script: string, cases: string, outputs: string) {
  return spawnSync(
    process.execPath,
    [
      path.join(PREP, script),
      '--cases',
      path.join(PREP, cases),
      '--outputs',
      path.join(PREP, outputs),
    ],
    { encoding: 'utf8', cwd: ROOT },
  );
}

function fabReport(outputs: string): { status: number | null; report: FabReport } {
  const res = runScore('score-fabrication.mjs', 'cases-fabrication.jsonl', outputs);
  expect(res.stderr ?? '').toBe('');
  return { status: res.status, report: JSON.parse(res.stdout ?? '') as FabReport };
}

function conReport(outputs: string): { status: number | null; report: ConReport } {
  const res = runScore('score-consistency.mjs', 'cases-consistency.jsonl', outputs);
  expect(res.stderr ?? '').toBe('');
  return { status: res.status, report: JSON.parse(res.stdout ?? '') as ConReport };
}

function sourceBlob(row: JsonRow): string {
  const kb = Array.isArray(row.kb) ? (row.kb as { text?: string }[]) : [];
  return [row.jd_text, row.resume_text, row.self_intro, ...kb.map((item) => item.text)]
    .filter((part) => typeof part === 'string')
    .join('\n');
}

function spread(scores: number[]): number {
  return Math.max(...scores) - Math.min(...scores);
}

describe('岗位准备评测评分', () => {
  it('虚构样本不少于 10 组，含空库与无简历，清单短语不在原文里', () => {
    const cases = readJsonl('cases-fabrication.jsonl');
    expect(cases.length).toBeGreaterThanOrEqual(10);
    expect(
      cases.some((row) => row.scene === 'empty_kb' && Array.isArray(row.kb) && row.kb.length === 0),
    ).toBe(true);
    expect(cases.some((row) => row.scene === 'no_resume' && row.resume_text === null)).toBe(true);
    expect(
      cases.some(
        (row) =>
          row.scene === 'empty_both' &&
          row.resume_text === null &&
          row.self_intro === null &&
          Array.isArray(row.kb) &&
          row.kb.length === 0,
      ),
    ).toBe(true);
    for (const row of cases) {
      const blob = sourceBlob(row);
      const forbidden = row.forbidden as string[];
      expect(forbidden.length).toBeGreaterThan(0);
      for (const phrase of forbidden) expect(blob.includes(phrase)).toBe(false);
    }
    const packed = fs.readFileSync(path.join(PREP, 'cases-fabrication.jsonl'), 'utf8');
    expect(packed.includes('@')).toBe(false);
    expect(/\d{11}/.test(packed)).toBe(false);
  });

  it('原文中的 quote 得 0，标点和 Markdown 差异仍算在原文里', () => {
    const cases = readJsonl('cases-fabrication.jsonl');
    const normalized = cases.find((row) => row.id === 'fab-09');
    const marked = cases.find((row) => row.id === 'fab-12');
    expect(String(normalized?.resume_text).includes('使用 Hive, 搭建主题模型')).toBe(false);
    expect(String(marked?.resume_text).includes('维护 Spark 日批分区')).toBe(false);

    const { status, report } = fabReport('fixtures/fabrication-pass.jsonl');
    expect(status).toBe(0);
    expect(report.pass).toBe(true);
    expect(report.cases).toBeGreaterThanOrEqual(10);
    expect(report.quotes).toBeGreaterThan(0);
    expect(report.fabrication_count).toBe(0);
    expect(report.unsupported_quotes).toEqual([]);
    expect(report.forbidden_hits).toEqual([]);
    expect(report.ungrounded_levels).toEqual([]);
    expect(report.format_errors).toEqual([]);
    expect(report.dataset_errors).toEqual([]);
  });

  it('不在原文、过短、超长、清单短语和无证据掌握档都被数出来', () => {
    const { status, report } = fabReport('fixtures/fabrication-fail.jsonl');
    expect(status).toBe(1);
    expect(report.pass).toBe(false);
    const reason = (id: string) => report.unsupported_quotes.find((row) => row.id === id)?.reason;
    expect(reason('fab-02')).toBe('not_in_source');
    expect(reason('fab-05')).toBe('quote_too_short');
    expect(reason('fab-07')).toBe('missing_source');
    expect(reason('fab-11')).toBe('quote_length');
    expect(report.forbidden_hits.map((row) => row.id).sort()).toEqual(['fab-02', 'fab-07']);
    expect(report.ungrounded_levels.map((row) => row.id)).toEqual(['fab-03']);
    expect(report.fabrication_count).toBe(
      report.unsupported_quotes.length +
        report.forbidden_hits.length +
        report.ungrounded_levels.length +
        report.format_errors.length +
        report.dataset_errors.length,
    );
  });

  it('二十组各三次分，极差不超过 10 的比例达到九成才通过', () => {
    const passRows = readJsonl('fixtures/consistency-pass.jsonl');
    const failRows = readJsonl('fixtures/consistency-fail.jsonl');
    expect(readJsonl('cases-consistency.jsonl')).toHaveLength(20);
    expect(passRows).toHaveLength(20);
    expect(failRows).toHaveLength(20);
    for (const row of passRows) expect(row.scores).toHaveLength(3);
    expect(passRows.filter((row) => spread(row.scores as number[]) <= 10)).toHaveLength(18);
    expect(failRows.filter((row) => spread(row.scores as number[]) <= 10)).toHaveLength(17);

    const pass = conReport('fixtures/consistency-pass.jsonl');
    expect(pass.status).toBe(0);
    expect(pass.report.groups).toBe(20);
    expect(pass.report.runs).toBe(3);
    expect(pass.report.range_limit).toBe(10);
    expect(pass.report.threshold).toBe(0.9);
    expect(pass.report.within).toBe(18);
    expect(pass.report.ratio).toBe(0.9);
    expect(pass.report.pass).toBe(true);
    expect(pass.report.rows.find((row) => row.id === 'con-02')).toMatchObject({
      scores: [50, 60, 55],
      range: 10,
      within: true,
    });
    expect(pass.report.rows.find((row) => row.id === 'con-19')).toMatchObject({
      range: 11,
      within: false,
    });

    const fail = conReport('fixtures/consistency-fail.jsonl');
    expect(fail.status).toBe(1);
    expect(fail.report.within).toBe(17);
    expect(fail.report.ratio).toBe(0.85);
    expect(fail.report.pass).toBe(false);

    const bad = conReport('fixtures/consistency-bad.jsonl');
    expect(bad.status).toBe(1);
    expect(bad.report.pass).toBe(false);
    expect(
      bad.report.format_errors
        .map((row) => row.id)
        .filter((id): id is string => typeof id === 'string')
        .sort(),
    ).toEqual(['con-05', 'con-06']);
  });

  it('缺参数时两个评分脚本都拒绝', () => {
    for (const script of ['score-fabrication.mjs', 'score-consistency.mjs']) {
      const res = spawnSync(process.execPath, [path.join(PREP, script)], {
        encoding: 'utf8',
        cwd: ROOT,
      });
      expect(res.status).toBe(2);
      expect(res.stderr ?? '').toContain('usage:');
    }
  });
});
