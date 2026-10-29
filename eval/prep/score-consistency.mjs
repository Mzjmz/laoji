#!/usr/bin/env node
/**
 * 匹配一致性夹具评分。不调用模型。
 * 20 组样本各 3 个 0–100 的整数分。同组极差 ≤10 的组数 / 20 ≥ 90% 时通过。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const GROUP_COUNT = 20;
const RUNS = 3;
const RANGE_LIMIT = 10;
const THRESHOLD_NUM = 9;
const THRESHOLD_DEN = 10;

export function readJsonl(file) {
  const text = readFileSync(file, 'utf8');
  const rows = [];
  const errors = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line) continue;
    try {
      rows.push(JSON.parse(line));
    } catch {
      errors.push({ line: i + 1, reason: 'invalid_json' });
    }
  }
  return { rows, errors };
}

function isScore(value) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 100;
}

function spread(scores) {
  let min = scores[0];
  let max = scores[0];
  for (const score of scores) {
    if (score < min) min = score;
    if (score > max) max = score;
  }
  return max - min;
}

function datasetErrorsOf(rows) {
  const errors = [];
  const seen = new Set();
  for (const sample of rows) {
    const id = sample && typeof sample.id === 'string' ? sample.id : '';
    if (!id) {
      errors.push({ reason: 'bad_id' });
      continue;
    }
    if (seen.has(id)) errors.push({ id, reason: 'duplicate_case' });
    seen.add(id);
    if (typeof sample.jd_text !== 'string' || sample.jd_text.trim() === '') {
      errors.push({ id, reason: 'bad_jd' });
    }
  }
  if (rows.length !== GROUP_COUNT) errors.push({ reason: 'group_count', count: rows.length });
  return errors;
}

export function scoreConsistency(caseDoc, outputDoc) {
  const formatErrors = [];
  for (const error of caseDoc.errors) formatErrors.push({ line: error.line, reason: error.reason });
  for (const error of outputDoc.errors) formatErrors.push({ line: error.line, reason: error.reason });
  const datasetErrors = datasetErrorsOf(caseDoc.rows);

  const outputs = new Map();
  for (const row of outputDoc.rows) {
    if (!row || typeof row.id !== 'string' || row.id === '') {
      formatErrors.push({ reason: 'bad_output_id' });
      continue;
    }
    if (outputs.has(row.id)) formatErrors.push({ id: row.id, reason: 'duplicate_output' });
    outputs.set(row.id, row);
  }

  const caseIds = new Set();
  const scored = [];
  let within = 0;

  for (const sample of caseDoc.rows) {
    if (!sample || typeof sample.id !== 'string') continue;
    caseIds.add(sample.id);
    const output = outputs.get(sample.id);
    if (!output) {
      formatErrors.push({ id: sample.id, reason: 'missing_output' });
      continue;
    }
    const scores = output.scores;
    if (!Array.isArray(scores) || scores.length !== RUNS || !scores.every(isScore)) {
      formatErrors.push({ id: sample.id, reason: 'bad_scores' });
      continue;
    }
    const range = spread(scores);
    const ok = range <= RANGE_LIMIT;
    if (ok) within += 1;
    scored.push({ id: sample.id, scores, range, within: ok });
  }

  for (const id of outputs.keys()) {
    if (!caseIds.has(id)) formatErrors.push({ id, reason: 'unknown_output' });
  }

  scored.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const groups = caseDoc.rows.length;
  const ratio = groups === 0 ? 0 : within / groups;
  const pass =
    formatErrors.length === 0 &&
    datasetErrors.length === 0 &&
    groups === GROUP_COUNT &&
    within * THRESHOLD_DEN >= groups * THRESHOLD_NUM;

  return {
    groups,
    runs: RUNS,
    range_limit: RANGE_LIMIT,
    threshold: THRESHOLD_NUM / THRESHOLD_DEN,
    within,
    ratio,
    pass,
    format_errors: formatErrors,
    dataset_errors: datasetErrors,
    rows: scored,
  };
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token !== '--cases' && token !== '--outputs') return null;
    const value = argv[i + 1];
    if (!value || value.startsWith('--')) return null;
    out[token.slice(2)] = value;
    i += 1;
  }
  if (!out.cases || !out.outputs) return null;
  return out;
}

function invokedDirectly() {
  const entry = process.argv[1];
  if (!entry) return false;
  return path.resolve(entry) === path.resolve(fileURLToPath(import.meta.url));
}

function main(argv) {
  const args = parseArgs(argv);
  if (!args) {
    process.stderr.write('usage: score-consistency.mjs --cases <jsonl> --outputs <jsonl>\n');
    return 2;
  }
  let caseDoc;
  let outputDoc;
  try {
    caseDoc = readJsonl(args.cases);
    outputDoc = readJsonl(args.outputs);
  } catch {
    process.stderr.write('cannot read input\n');
    return 2;
  }
  const report = scoreConsistency(caseDoc, outputDoc);
  process.stdout.write(`${JSON.stringify(report)}\n`);
  return report.pass ? 0 : 1;
}

if (invokedDirectly()) process.exit(main(process.argv.slice(2)));
