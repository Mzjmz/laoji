#!/usr/bin/env node
/**
 * JD / 简历评测报告。只读 recorded 或 mock 回答，写出 Markdown 与 JSON。
 * 不调用模型，不读密钥，不发网络请求。--live 或其它来源直接拒绝。
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SOURCES = new Set(['recorded', 'mock']);
const EVIDENCE = new Set(['jd', 'resume']);
const REASONS = [
  'missing_response',
  'score_range',
  'no_evidence',
  'bad_evidence',
  'quote_length',
  'not_in_source',
  'pii',
  'forbidden',
];
const PII = [
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/,
  /(?<!\d)1[3-9]\d{9}(?!\d)/,
  /(?<!\d)\d{17}[\dXx](?!\d)/,
];
const FILE_NAME = /^(?:jd|resume)\/[a-z0-9-]+\.md$/;

function refuse(message) {
  process.stderr.write(`refuse: ${message}\n`);
  process.exit(2);
}

function readJsonl(file) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    refuse(`cannot read ${path.basename(file)}`);
  }
  const rows = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line) continue;
    try {
      rows.push(JSON.parse(line));
    } catch {
      refuse(`invalid json at line ${i + 1}`);
    }
  }
  return rows;
}

function loadSample(root, row, index) {
  if (!row || typeof row.id !== 'string' || !row.id) refuse(`case ${index + 1} missing id`);
  if (typeof row.title !== 'string' || !row.title) refuse(`case ${row.id} missing title`);
  for (const key of ['jd_file', 'resume_file']) {
    if (typeof row[key] !== 'string' || !FILE_NAME.test(row[key])) refuse(`case ${row.id} bad ${key}`);
  }
  let jd;
  let resume;
  try {
    jd = readFileSync(path.join(root, row.jd_file), 'utf8');
    resume = readFileSync(path.join(root, row.resume_file), 'utf8');
  } catch (error) {
    if (error && error.code === 'ENOENT') refuse(`missing fixture for ${row.id}`);
    throw error;
  }
  const mustNot = Array.isArray(row.must_not) ? row.must_not : [];
  if (!mustNot.every((item) => typeof item === 'string' && item.length > 0)) {
    refuse(`case ${row.id} bad must_not`);
  }
  return { id: row.id, title: row.title, jd, resume, mustNot };
}

function responseText(row) {
  const parts = [];
  if (typeof row.summary === 'string') parts.push(row.summary);
  if (Array.isArray(row.evidence)) {
    for (const item of row.evidence) {
      if (item && typeof item.quote === 'string') parts.push(item.quote);
    }
  }
  return parts.join('\n');
}

function judge(sample, response) {
  if (!response) return ['missing_response'];
  const reasons = [];
  const { score } = response;
  if (typeof score !== 'number' || !Number.isInteger(score) || score < 0 || score > 100) {
    reasons.push('score_range');
  }
  const evidence = response.evidence;
  if (!Array.isArray(evidence) || evidence.length === 0) reasons.push('no_evidence');
  else {
    for (const item of evidence) {
      if (!item || !EVIDENCE.has(item.type) || typeof item.quote !== 'string') {
        reasons.push('bad_evidence');
        continue;
      }
      const points = [...item.quote].length;
      if (points < 6 || points > 120) {
        reasons.push('quote_length');
        continue;
      }
      const source = item.type === 'jd' ? sample.jd : sample.resume;
      if (!source.includes(item.quote)) reasons.push('not_in_source');
    }
  }
  const blob = responseText(response);
  if (PII.some((pattern) => pattern.test(blob))) reasons.push('pii');
  if (sample.mustNot.some((phrase) => blob.includes(phrase))) reasons.push('forbidden');
  return REASONS.filter((reason) => reasons.includes(reason));
}

function sourceLabel(responses) {
  const kinds = [...new Set(responses.map((row) => row.source))];
  if (kinds.length === 1) return kinds[0];
  if (kinds.length === 0) return 'recorded';
  return 'mixed';
}

function buildReport(samples, responses) {
  const byId = new Map();
  for (const row of responses) {
    if (byId.has(row.case_id)) refuse(`duplicate response ${row.case_id}`);
    byId.set(row.case_id, row);
  }
  const known = new Set(samples.map((sample) => sample.id));
  for (const row of responses) {
    if (!known.has(row.case_id)) refuse(`unknown case ${row.case_id}`);
  }
  const failedCases = [];
  for (const sample of samples) {
    const reasons = judge(sample, byId.get(sample.id));
    if (reasons.length > 0) failedCases.push({ id: sample.id, title: sample.title, reasons });
  }
  const cases = samples.length;
  const passed = cases - failedCases.length;
  return {
    kind: 'jd-resume-eval',
    source: sourceLabel(responses),
    cases,
    passed,
    failed: failedCases.length,
    pass_rate: Math.round((passed * 10000) / cases) / 10000,
    failed_cases: failedCases,
  };
}

function renderMarkdown(report) {
  const rate = `${(report.pass_rate * 100).toFixed(1)}%`;
  const lines = [
    '# JD / 简历评测报告',
    '',
    '来源是录制或 mock 回答。本报告不调用模型。',
    '',
    '| 项 | 值 |',
    '|---|---|',
    `| 用例 | ${report.cases} |`,
    `| 通过 | ${report.passed} |`,
    `| 失败 | ${report.failed} |`,
    `| 通过率 | ${rate} |`,
    '',
    '## 失败样例',
    '',
  ];
  if (report.failed_cases.length === 0) lines.push('无', '');
  else {
    for (const row of report.failed_cases) {
      lines.push(`### ${row.id} ${row.title}`, '');
      for (const reason of row.reasons) lines.push(`- ${reason}`);
      lines.push('');
    }
  }
  return `${lines.join('\n')}`;
}

function parseArgs(argv) {
  const out = { live: false, cases: '', responses: '', outDir: '' };
  const keys = { '--cases': 'cases', '--responses': 'responses', '--out-dir': 'outDir' };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--live') {
      out.live = true;
      continue;
    }
    const key = keys[arg];
    if (!key) refuse(`unknown argument ${arg}`);
    const value = argv[i + 1];
    if (!value || value.startsWith('--')) refuse(`missing value for ${arg}`);
    out[key] = value;
    i += 1;
  }
  return out;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.live) refuse('live models are not allowed');
  if (!args.cases || !args.responses || !args.outDir) {
    refuse('cases, responses, and out-dir are required');
  }
  const root = path.dirname(path.resolve(args.cases));
  const caseRows = readJsonl(args.cases);
  if (caseRows.length === 0) refuse('no cases');
  const seen = new Set();
  const samples = caseRows.map((row, index) => {
    const id = row && row.id;
    if (seen.has(id)) refuse(`duplicate case ${id}`);
    seen.add(id);
    return loadSample(root, row, index);
  });
  const responses = readJsonl(args.responses);
  for (const row of responses) {
    if (!row || typeof row.case_id !== 'string' || !row.case_id) refuse('response missing case_id');
    if (!SOURCES.has(row.source)) refuse(`source ${String(row.source)} is not recorded or mock`);
  }
  const report = buildReport(samples, responses);
  mkdirSync(args.outDir, { recursive: true });
  const json = `${JSON.stringify(report, null, 2)}\n`;
  writeFileSync(path.join(args.outDir, 'report.json'), json);
  writeFileSync(path.join(args.outDir, 'report.md'), renderMarkdown(report));
  process.stdout.write(json);
  process.exit(report.failed === 0 ? 0 : 1);
}

const self = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(self)) main();
