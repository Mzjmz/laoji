/**
 * T52-02：只读扫描 openapi x-error-codes、info.description 的码→状态、
 * respond.ts 的 ERROR_STATUS、src/mocks 下各 handlers.ts 的 err(status, code)。
 * 不一致输出 Markdown。不改 handlers.ts。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { parse } from 'yaml';
import { ERROR_CODE_ALLOWLIST } from './error-code-allowlist';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(SCRIPT_DIR, '..');
const REPO_ROOT = path.resolve(WEB_ROOT, '..');
const OPENAPI = path.join(REPO_ROOT, 'api/openapi.yaml');
const RESPOND = path.join(WEB_ROOT, 'src/server/http/respond.ts');
const MOCKS = path.join(WEB_ROOT, 'src/mocks');

export type MismatchKind = 'respond' | 'description' | 'msw';

export type AllowlistEntry = {
  kind: MismatchKind;
  code: string;
  status: number | null;
  expected: number | null;
  file?: string;
  reason: string;
};

export type Mismatch = {
  kind: MismatchKind;
  code: string;
  status: number | null;
  expected: number | null;
  file: string;
  line?: number;
  detail: string;
};

export type MswCall = {
  file: string;
  line: number;
  status: number;
  code: string;
};

export type Report = {
  xErrorCodes: Record<string, number>;
  respond: Record<string, number>;
  description: Array<{ code: string; status: number }>;
  mswCalls: MswCall[];
  mismatches: Mismatch[];
  leftover: Mismatch[];
  unusedAllowlist: AllowlistEntry[];
};

type Spec = { info?: { description?: string; 'x-error-codes'?: Record<string, unknown> } };

function posixRel(abs: string): string {
  return path.relative(REPO_ROOT, abs).replaceAll('\\', '/');
}

function statusOf(code: string, value: unknown): number {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 100 && value <= 599) {
    return value;
  }
  if (typeof value === 'string') {
    const matched = /^(\d{3})(?:\s|$)/.exec(value);
    if (matched?.[1]) return Number(matched[1]);
  }
  throw new Error(`no x-error-codes status for ${code}`);
}

function parseXErrorCodes(spec: Spec): Record<string, number> {
  const raw = spec.info?.['x-error-codes'];
  if (!raw || typeof raw !== 'object') throw new Error('openapi info.x-error-codes missing');
  const out: Record<string, number> = {};
  for (const [code, value] of Object.entries(raw)) out[code] = statusOf(code, value);
  return out;
}

function parseRespond(text: string): Record<string, number> {
  const block = /export const ERROR_STATUS = \{([^}]+)\}/.exec(text);
  if (!block?.[1]) throw new Error('respond.ts ERROR_STATUS missing');
  const out: Record<string, number> = {};
  for (const matched of block[1].matchAll(/^\s*([A-Z][A-Z0-9_]*):\s*(\d{3}),?\s*$/gm)) {
    if (matched[1] && matched[2]) out[matched[1]] = Number(matched[2]);
  }
  if (Object.keys(out).length === 0) throw new Error('respond.ts ERROR_STATUS empty');
  return out;
}

function negated(text: string, index: number): boolean {
  const before = text.slice(Math.max(0, index - 24), index);
  return /no longer\s+$/i.test(before) || /不再(?:是)?\s*$/.test(before);
}

function parseDescription(text: string): Array<{ code: string; status: number }> {
  const pairs: Array<{ code: string; status: number }> = [];
  const push = (code: string, status: number) => {
    if (!pairs.some((row) => row.code === code && row.status === status)) {
      pairs.push({ code, status });
    }
  };
  for (const matched of text.matchAll(/\b([A-Z][A-Z0-9_]{2,})\((\d{3})\)/g)) {
    if (matched[1] && matched[2]) push(matched[1], Number(matched[2]));
  }
  for (const matched of text.matchAll(/\b(\d{3})\s+([A-Z][A-Z0-9_]{2,})\b/g)) {
    if (!matched[1] || !matched[2] || negated(text, matched.index ?? 0)) continue;
    push(matched[2], Number(matched[1]));
  }
  for (const matched of text.matchAll(/\b(\d{3})\s*[（(]([^）)]*)[）)]/g)) {
    const inner = matched[2] ?? '';
    const status = Number(matched[1]);
    for (const innerMatch of inner.matchAll(/\b([A-Z][A-Z0-9_]{2,})\b/g)) {
      if (innerMatch[1]) push(innerMatch[1], status);
    }
  }
  return pairs;
}

function listHandlerFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (current: string) => {
    for (const ent of fs.readdirSync(current, { withFileTypes: true })) {
      if (ent.name === 'node_modules' || ent.name === 'generated') continue;
      const abs = path.join(current, ent.name);
      if (ent.isDirectory()) walk(abs);
      else if (ent.name === 'handlers.ts') out.push(abs);
    }
  };
  walk(dir);
  return out.sort();
}

function parseErrCalls(file: string, text: string): MswCall[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const out: MswCall[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'err'
    ) {
      const statusArg = node.arguments[0];
      const codeArg = node.arguments[1];
      const literalCode =
        codeArg && (ts.isStringLiteral(codeArg) || ts.isNoSubstitutionTemplateLiteral(codeArg))
          ? codeArg.text
          : undefined;
      if (statusArg && ts.isNumericLiteral(statusArg) && literalCode) {
        out.push({
          file: posixRel(file),
          line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
          status: Number(statusArg.text),
          code: literalCode,
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

function allowlisted(entry: AllowlistEntry, mismatch: Mismatch): boolean {
  if (entry.kind !== mismatch.kind || entry.code !== mismatch.code) return false;
  if (entry.status !== mismatch.status || entry.expected !== mismatch.expected) return false;
  if (!entry.file) return true;
  return mismatch.file.replaceAll('\\', '/') === entry.file.replaceAll('\\', '/');
}

function mapDiffs(
  kind: MismatchKind,
  file: string,
  actual: Record<string, number>,
  expected: Record<string, number>,
): Mismatch[] {
  const out: Mismatch[] = [];
  const codes = new Set([...Object.keys(actual), ...Object.keys(expected)]);
  for (const code of [...codes].sort()) {
    const status = Object.prototype.hasOwnProperty.call(actual, code) ? actual[code]! : null;
    const want = Object.prototype.hasOwnProperty.call(expected, code) ? expected[code]! : null;
    if (status === want) continue;
    out.push({
      kind,
      code,
      status,
      expected: want,
      file,
      detail:
        status == null
          ? `missing (expected ${want})`
          : want == null
            ? `extra status ${status}`
            : `status ${status} ≠ ${want}`,
    });
  }
  return out;
}

export function checkErrorCodes(): Report {
  const spec = parse(fs.readFileSync(OPENAPI, 'utf8')) as Spec;
  const xErrorCodes = parseXErrorCodes(spec);
  const respond = parseRespond(fs.readFileSync(RESPOND, 'utf8'));
  const description = parseDescription(spec.info?.description ?? '');
  const mswCalls = listHandlerFiles(MOCKS).flatMap((file) =>
    parseErrCalls(file, fs.readFileSync(file, 'utf8')),
  );

  const mismatches: Mismatch[] = [...mapDiffs('respond', posixRel(RESPOND), respond, xErrorCodes)];
  for (const row of description) {
    const want = Object.prototype.hasOwnProperty.call(xErrorCodes, row.code)
      ? xErrorCodes[row.code]!
      : null;
    if (want === row.status) continue;
    mismatches.push({
      kind: 'description',
      code: row.code,
      status: row.status,
      expected: want,
      file: posixRel(OPENAPI),
      detail:
        want == null
          ? `info.description status ${row.status} (code not in x-error-codes)`
          : `info.description status ${row.status} ≠ x-error-codes ${want}`,
    });
  }
  for (const call of mswCalls) {
    const want = Object.prototype.hasOwnProperty.call(xErrorCodes, call.code)
      ? xErrorCodes[call.code]!
      : null;
    if (want === call.status) continue;
    mismatches.push({
      kind: 'msw',
      code: call.code,
      status: call.status,
      expected: want,
      file: call.file,
      line: call.line,
      detail:
        want == null
          ? `err(${call.status}, '${call.code}') code not in x-error-codes`
          : `err(${call.status}, '${call.code}') ≠ ${want}`,
    });
  }

  const allowlist: AllowlistEntry[] = ERROR_CODE_ALLOWLIST.map((row) => ({
    kind: row.kind,
    code: row.code,
    status: row.status,
    expected: row.expected,
    file: row.file,
    reason: row.reason,
  }));
  const leftover = mismatches.filter(
    (mismatch) => !allowlist.some((entry) => allowlisted(entry, mismatch)),
  );
  const unusedAllowlist = allowlist.filter(
    (entry) => !entry.reason.trim() || !mismatches.some((mismatch) => allowlisted(entry, mismatch)),
  );
  return { xErrorCodes, respond, description, mswCalls, mismatches, leftover, unusedAllowlist };
}

function cell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

function where(mismatch: Mismatch): string {
  return mismatch.line ? `${mismatch.file}:${mismatch.line}` : mismatch.file;
}

export function formatMarkdown(report: Report): string {
  const rows = (items: Mismatch[]) =>
    items
      .map(
        (item) =>
          `| ${item.kind} | ${cell(item.code)} | ${item.status ?? '—'} | ${item.expected ?? '—'} | ${cell(where(item))} | ${cell(item.detail)} |`,
      )
      .join('\n');
  const allowlistedItems = report.mismatches.filter((item) => !report.leftover.includes(item));
  const unused = report.unusedAllowlist
    .map(
      (entry) => `- ${entry.kind} ${entry.code} ${entry.status}→${entry.expected}：${entry.reason}`,
    )
    .join('\n');
  const mismatchSection = report.leftover.length
    ? `| kind | code | 实际 | 期望 | 位置 | 说明 |\n|---|---|---|---|---|---|\n${rows(report.leftover)}`
    : '无不一致项。';
  const allowSection = allowlistedItems.length
    ? `| kind | code | 实际 | 期望 | 位置 | 说明 |\n|---|---|---|---|---|---|\n${rows(allowlistedItems)}`
    : '无。';
  return [
    '# 错误码一致性扫描',
    '',
    '对照：openapi `info.x-error-codes`、`info.description` 的码→状态、`respond.ts` 的 `ERROR_STATUS`、`src/mocks` 下各 `handlers.ts` 的 `err(status, code)`。',
    '',
    `x-error-codes ${Object.keys(report.xErrorCodes).length} 个；respond.ts ${Object.keys(report.respond).length} 个；description ${report.description.length} 处；MSW err() ${report.mswCalls.length} 次。`,
    '',
    '## 不一致',
    '',
    mismatchSection,
    '',
    '## 已列入 allowlist',
    '',
    allowSection,
    '',
    '## 未命中的 allowlist',
    '',
    unused || '无。',
    '',
  ].join('\n');
}

function isDirectRun(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return path.normalize(fileURLToPath(import.meta.url)) === path.normalize(path.resolve(entry));
}

if (isDirectRun()) {
  const report = checkErrorCodes();
  process.stdout.write(formatMarkdown(report));
  if (report.leftover.length > 0 || report.unusedAllowlist.length > 0) process.exitCode = 1;
}
