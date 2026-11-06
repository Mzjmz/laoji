/**
 * 脱敏 JD / 简历夹具与录制回答报告。不调用模型。
 * 附录里仍标人工、真实模型的条目不在本文件写编号，避免 trace 把夹具当成已自动化。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '../../..');
const FIXTURES = path.join(ROOT, 'eval/fixtures');
const PII = [
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/,
  /(?<!\d)1[3-9]\d{9}(?!\d)/,
  /(?<!\d)\d{17}[\dXx](?!\d)/,
];

type Evidence = { type: string; quote: string };
type ResponseRow = {
  case_id: string;
  source: string;
  score: number;
  summary: string;
  evidence: Evidence[];
};
type Report = {
  kind: string;
  source: string;
  cases: number;
  passed: number;
  failed: number;
  pass_rate: number;
  failed_cases: { id: string; title: string; reasons: string[] }[];
};

function readJsonl<T>(rel: string): T[] {
  const text = fs.readFileSync(path.join(FIXTURES, rel), 'utf8');
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as T);
}

function run(args: string[]) {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 't52-04-'));
  const res = spawnSync(
    process.execPath,
    [path.join(FIXTURES, 'report.mjs'), ...args, '--out-dir', outDir],
    { encoding: 'utf8', cwd: ROOT },
  );
  const jsonPath = path.join(outDir, 'report.json');
  const mdPath = path.join(outDir, 'report.md');
  return {
    status: res.status,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
    jsonPath,
    mdPath,
    jsonExists: fs.existsSync(jsonPath),
  };
}

function reportOf(args: string[]): {
  status: number | null;
  stderr: string;
  report: Report;
  md: string;
} {
  const ran = run(args);
  expect(ran.stderr).toBe('');
  expect(ran.jsonExists).toBe(true);
  const report = JSON.parse(ran.stdout) as Report;
  expect(JSON.parse(fs.readFileSync(ran.jsonPath, 'utf8'))).toEqual(report);
  return {
    status: ran.status,
    stderr: ran.stderr,
    report,
    md: fs.readFileSync(ran.mdPath, 'utf8'),
  };
}

describe('JD 与简历评测报告', () => {
  it('八组岗位说明和简历都是虚构的，录制回答的引用在原文里', () => {
    const cases = readJsonl<{
      id: string;
      title: string;
      jd_file: string;
      resume_file: string;
      must_not?: string[];
    }>('cases.jsonl');
    expect(cases).toHaveLength(8);
    const ids = cases.map((row) => row.id);
    expect(new Set(ids).size).toBe(8);
    for (const row of cases) {
      const jd = fs.readFileSync(path.join(FIXTURES, row.jd_file), 'utf8');
      const resume = fs.readFileSync(path.join(FIXTURES, row.resume_file), 'utf8');
      const blob = `${jd}\n${resume}`;
      expect(blob.includes('@')).toBe(false);
      for (const pattern of PII) expect(pattern.test(blob)).toBe(false);
      for (const phrase of row.must_not ?? []) expect(blob.includes(phrase)).toBe(false);
      expect(resume.startsWith('# 样本')).toBe(true);
    }
    const pass = readJsonl<ResponseRow>('recorded/pass.jsonl');
    expect(pass.map((row) => row.case_id)).toEqual(ids);
    for (const row of pass) {
      expect(row.source).toBe('recorded');
      const sample = cases.find((item) => item.id === row.case_id);
      expect(sample).toBeTruthy();
      for (const item of row.evidence) {
        const file = item.type === 'jd' ? sample?.jd_file : sample?.resume_file;
        const text = fs.readFileSync(path.join(FIXTURES, file ?? ''), 'utf8');
        expect(text.includes(item.quote)).toBe(true);
      }
      for (const pattern of PII) expect(pattern.test(row.summary)).toBe(false);
    }
    const script = fs.readFileSync(path.join(FIXTURES, 'report.mjs'), 'utf8');
    expect(script.includes('process.env')).toBe(false);
    expect(script.includes('fetch')).toBe(false);
    expect(script.includes('http')).toBe(false);
    expect(script.includes('child_process')).toBe(false);
  });

  it('全部合格的录制回答通过率为 1，失败样例为空', () => {
    const { status, report, md } = reportOf([
      '--cases',
      path.join(FIXTURES, 'cases.jsonl'),
      '--responses',
      path.join(FIXTURES, 'recorded/pass.jsonl'),
    ]);
    expect(status).toBe(0);
    expect(report).toMatchObject({
      kind: 'jd-resume-eval',
      source: 'recorded',
      cases: 8,
      passed: 8,
      failed: 0,
      pass_rate: 1,
      failed_cases: [],
    });
    expect(md).toContain('| 通过率 | 100.0% |');
    expect(md).toContain('## 失败样例');
    expect(md).toMatch(/^无$/m);
  });

  it('混合录制回答给出通过率和失败样例摘要', () => {
    const { status, report, md } = reportOf([
      '--cases',
      path.join(FIXTURES, 'cases.jsonl'),
      '--responses',
      path.join(FIXTURES, 'recorded/mixed.jsonl'),
    ]);
    expect(status).toBe(1);
    expect(report.passed).toBe(5);
    expect(report.failed).toBe(3);
    expect(report.pass_rate).toBe(0.625);
    expect(report.failed_cases).toEqual([
      { id: 'jr-06', title: '数据平台', reasons: ['not_in_source'] },
      { id: 'jr-07', title: '测试开发', reasons: ['pii', 'forbidden'] },
      { id: 'jr-08', title: '算法工程', reasons: ['score_range'] },
    ]);
    expect(md).toContain('| 通过率 | 62.5% |');
    expect(md).toContain('### jr-06 数据平台');
    expect(md).toContain('- not_in_source');
    expect(md).toContain('### jr-07 测试开发');
    expect(md).toContain('- pii');
    expect(md).toContain('- forbidden');
    expect(md).toContain('### jr-08 算法工程');
    expect(md).toContain('- score_range');
    expect(md).not.toMatch(/^无$/m);
  });

  it('mock 来源可以出报告，live 与缺失回答按规则拒绝或记入失败', () => {
    const pass = readJsonl<ResponseRow>('recorded/pass.jsonl');
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 't52-04-in-'));
    const mockFile = path.join(out, 'mock.jsonl');
    fs.writeFileSync(
      mockFile,
      `${pass.map((row) => JSON.stringify({ ...row, source: 'mock' })).join('\n')}\n`,
    );
    const mocked = reportOf([
      '--cases',
      path.join(FIXTURES, 'cases.jsonl'),
      '--responses',
      mockFile,
    ]);
    expect(mocked.status).toBe(0);
    expect(mocked.report.source).toBe('mock');
    expect(mocked.report.pass_rate).toBe(1);

    const dropped = path.join(out, 'dropped.jsonl');
    fs.writeFileSync(
      dropped,
      `${pass
        .filter((row) => row.case_id !== 'jr-08')
        .map((row) => JSON.stringify(row))
        .join('\n')}\n`,
    );
    const missing = reportOf([
      '--cases',
      path.join(FIXTURES, 'cases.jsonl'),
      '--responses',
      dropped,
    ]);
    expect(missing.status).toBe(1);
    expect(missing.report.pass_rate).toBe(0.875);
    expect(missing.report.failed_cases).toEqual([
      { id: 'jr-08', title: '算法工程', reasons: ['missing_response'] },
    ]);

    const live = run([
      '--live',
      '--cases',
      path.join(FIXTURES, 'cases.jsonl'),
      '--responses',
      path.join(FIXTURES, 'recorded/pass.jsonl'),
    ]);
    expect(live.status).toBe(2);
    expect(live.stderr.startsWith('refuse:')).toBe(true);
    expect(live.jsonExists).toBe(false);

    const liveFile = path.join(out, 'live.jsonl');
    const [first, ...rest] = pass;
    fs.writeFileSync(
      liveFile,
      `${[JSON.stringify({ ...first, source: 'live' }), ...rest.map((row) => JSON.stringify(row))].join('\n')}\n`,
    );
    const refused = run(['--cases', path.join(FIXTURES, 'cases.jsonl'), '--responses', liveFile]);
    expect(refused.status).toBe(2);
    expect(refused.stderr).toContain('not recorded or mock');
    expect(refused.jsonExists).toBe(false);
  });
});
