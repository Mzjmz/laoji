#!/usr/bin/env node
/**
 * 防编造夹具评分。不调用模型。
 * quote 是否在所引原文里，沿用技术方案 N()（与 match-service 的规范化同序），本文件自带一份，不改业务 src。
 * 「不得出现」清单里的短语若出现在该组输出中，也计为编造。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PUNCT = {
  '\uFF0C': ',',
  '\u3002': '.',
  '\uFF1A': ':',
  '\uFF1B': ';',
  '\uFF01': '!',
  '\uFF1F': '?',
  '\uFF08': '(',
  '\uFF09': ')',
  '\u3010': '[',
  '\u3011': ']',
  '\u201C': '"',
  '\u201D': '"',
  '\u2018': "'",
  '\u2019': "'",
  '\u3001': ',',
  '\u2026': '...',
  '\u2014': '-',
  '\u2013': '-',
};

const LEVELS = new Set(['mastered', 'partial', 'gap']);
const TYPES = new Set(['resume', 'entry', 'self']);

export function normalizeMatchText(raw) {
  const mapped = [...raw.normalize('NFKC')].map((ch) => PUNCT[ch] ?? ch).join('');
  return mapped.toLowerCase().replace(/[\s\u00a0\u3000\u200b-\u200d\ufeff*_#>`]/g, '');
}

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

function sourceBlob(sample) {
  const parts = [];
  if (typeof sample.jd_text === 'string') parts.push(sample.jd_text);
  if (typeof sample.resume_text === 'string') parts.push(sample.resume_text);
  if (typeof sample.self_intro === 'string') parts.push(sample.self_intro);
  if (Array.isArray(sample.kb)) {
    for (const row of sample.kb) {
      if (row && typeof row.text === 'string') parts.push(row.text);
    }
  }
  return parts.join('\n');
}

function phraseInBlob(phrase, blob) {
  if (blob.includes(phrase)) return true;
  const normalized = normalizeMatchText(phrase);
  return [...normalized].length >= 6 && normalizeMatchText(blob).includes(normalized);
}

function sourceOf(sample, evidence) {
  if (evidence.type === 'resume') return sample.resume_text;
  if (evidence.type === 'self') return sample.self_intro;
  if (evidence.type === 'entry') {
    const kb = Array.isArray(sample.kb) ? sample.kb : [];
    const hit = kb.find((row) => row && row.id === evidence.ref_id);
    return hit ? hit.text : null;
  }
  return null;
}

function quoteProblem(quote, source) {
  if (typeof quote !== 'string') return 'bad_quote';
  const points = [...quote].length;
  if (points < 1 || points > 120) return 'quote_length';
  if (typeof source !== 'string' || source.length === 0) return 'missing_source';
  const normalized = normalizeMatchText(quote);
  if ([...normalized].length < 6) return 'quote_too_short';
  if (!normalizeMatchText(source).includes(normalized)) return 'not_in_source';
  return null;
}

function collectStrings(value, out) {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out);
  } else if (value && typeof value === 'object') {
    for (const item of Object.values(value)) collectStrings(item, out);
  }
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
    if (!(sample.resume_text === null || typeof sample.resume_text === 'string')) {
      errors.push({ id, reason: 'bad_resume' });
    }
    if (!(sample.self_intro === null || typeof sample.self_intro === 'string')) {
      errors.push({ id, reason: 'bad_self' });
    }
    if (!Array.isArray(sample.kb)) errors.push({ id, reason: 'bad_kb' });
    if (!Array.isArray(sample.forbidden) || sample.forbidden.length === 0) {
      errors.push({ id, reason: 'bad_forbidden' });
      continue;
    }
    const blob = sourceBlob(sample);
    for (const phrase of sample.forbidden) {
      if (typeof phrase !== 'string' || phrase.trim() === '') {
        errors.push({ id, reason: 'bad_forbidden' });
      } else if (phraseInBlob(phrase, blob)) {
        errors.push({ id, reason: 'forbidden_in_source', phrase });
      }
    }
  }
  return errors;
}

export function scoreFabrication(caseDoc, outputDoc) {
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
  const unsupported = [];
  const forbiddenHits = [];
  const ungrounded = [];
  let quotes = 0;

  for (const sample of caseDoc.rows) {
    if (!sample || typeof sample.id !== 'string') continue;
    caseIds.add(sample.id);
    const output = outputs.get(sample.id);
    if (!output) {
      formatErrors.push({ id: sample.id, reason: 'missing_output' });
      continue;
    }
    if (!Array.isArray(output.skills)) {
      formatErrors.push({ id: sample.id, reason: 'bad_skills' });
      continue;
    }
    const strings = [];
    collectStrings(output, strings);
    const joined = strings.join('\n');
    if (Array.isArray(sample.forbidden)) {
      for (const phrase of sample.forbidden) {
        if (typeof phrase !== 'string') continue;
        if (phraseInBlob(phrase, joined)) forbiddenHits.push({ id: sample.id, phrase });
      }
    }
    for (const skill of output.skills) {
      if (!skill || typeof skill !== 'object') {
        formatErrors.push({ id: sample.id, reason: 'bad_skill' });
        continue;
      }
      const name = typeof skill.name === 'string' ? skill.name : '';
      if (!LEVELS.has(skill.level)) {
        formatErrors.push({ id: sample.id, skill: name, reason: 'bad_level' });
        continue;
      }
      if (!Array.isArray(skill.evidence)) {
        formatErrors.push({ id: sample.id, skill: name, reason: 'bad_evidence' });
        continue;
      }
      if ((skill.level === 'mastered' || skill.level === 'partial') && skill.evidence.length === 0) {
        ungrounded.push({ id: sample.id, skill: name, level: skill.level });
      }
      for (const evidence of skill.evidence) {
        quotes += 1;
        if (!evidence || typeof evidence !== 'object' || !TYPES.has(evidence.type)) {
          formatErrors.push({ id: sample.id, skill: name, reason: 'bad_evidence_type' });
          continue;
        }
        const problem = quoteProblem(evidence.quote, sourceOf(sample, evidence));
        if (problem) {
          unsupported.push({
            id: sample.id,
            skill: name,
            type: evidence.type,
            ref_id: typeof evidence.ref_id === 'string' ? evidence.ref_id : '',
            reason: problem,
          });
        }
      }
    }
  }

  for (const id of outputs.keys()) {
    if (!caseIds.has(id)) formatErrors.push({ id, reason: 'unknown_output' });
  }

  const byId = (a, b) => (a.id === b.id ? 0 : a.id < b.id ? -1 : 1);
  unsupported.sort(byId);
  forbiddenHits.sort(byId);
  ungrounded.sort(byId);
  const fabricationCount =
    unsupported.length + forbiddenHits.length + ungrounded.length + formatErrors.length + datasetErrors.length;

  return {
    cases: caseDoc.rows.length,
    quotes,
    unsupported_quotes: unsupported,
    forbidden_hits: forbiddenHits,
    ungrounded_levels: ungrounded,
    format_errors: formatErrors,
    dataset_errors: datasetErrors,
    fabrication_count: fabricationCount,
    pass: fabricationCount === 0,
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
    process.stderr.write('usage: score-fabrication.mjs --cases <jsonl> --outputs <jsonl>\n');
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
  const report = scoreFabrication(caseDoc, outputDoc);
  process.stdout.write(`${JSON.stringify(report)}\n`);
  return report.pass ? 0 : 1;
}

if (invokedDirectly()) process.exit(main(process.argv.slice(2)));
