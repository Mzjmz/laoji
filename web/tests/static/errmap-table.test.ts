/**
 * Q11-22 error code UI table.
 *
 * Source, in order: a design-v7 错误码-UI对照表.md copy in the repo, otherwise
 * docs/spec/error-codes.md (the in-repo error-code UI table), otherwise PRD
 * Appendix F. Each code → key is compared with src/lib/generated/error-map.ts.
 * A mismatch fails and names the codes.
 *
 * GONE with an empty or unknown reason resolves to common.expired, except on
 * the export page (export.link_expired). entry_closed and file_deleted stay
 * on their own keys.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ERROR_TABLE } from '@/lib/generated/error-map';
import { resolveError, type ErrorContext } from '@/lib/errors';

const REPO = path.resolve(__dirname, '../../..');
const SKIP = new Set(['node_modules', '.git', '.next', 'dist', 'coverage', 'playwright-report']);
const KEY = /[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*/g;

type Row = {
  code: string;
  status: number | null;
  details: string;
  keys: string[];
};

type Source = { kind: 'table' | 'appendix'; file: string; rows: Row[] };

function walk(dir: string, out: string[]): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const ent of entries) {
    if (SKIP.has(ent.name)) continue;
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(abs, out);
    else out.push(abs);
  }
}

function rel(abs: string): string {
  return path.relative(REPO, abs).replaceAll('\\', '/');
}

function splitRow(line: string): string[] {
  const safe = line.replace(/\\\|/g, '\u0000');
  const body = safe.trim().replace(/^\|/, '').replace(/\|$/, '');
  return body.split('|').map((cell) => cell.replaceAll('\u0000', '|').trim());
}

function tableLines(md: string): string[][] {
  return md
    .split(/\r?\n/)
    .filter((line) => {
      const trimmed = line.trim();
      return trimmed.startsWith('|') && !/^\|\s*-+/.test(trimmed);
    })
    .map(splitRow)
    .filter((cells) => cells.length >= 4 && cells.some((cell) => cell !== ''));
}

function keysOf(cell: string): string[] {
  return [...cell.matchAll(KEY)]
    .map((match) => match[0])
    .filter((key) => !key.startsWith('details.'));
}

function sliceSection(md: string, heading: string): string {
  const start = md.indexOf(heading);
  if (start < 0) return '';
  const rest = md.slice(start);
  const next = rest.indexOf('\n## ', heading.length);
  return next < 0 ? rest : rest.slice(0, next);
}

/** design-v7 columns, or the generated | code | HTTP | details | 文案 key | table. */
function parseErrorTable(md: string): Row[] {
  const bounded = md.includes('## 错误码')
    ? sliceSection(md, '## 错误码')
    : (md.split('**新增 key')[0] ?? md);
  const grid = tableLines(bounded);
  if (grid.length === 0) return [];
  const data = grid[0]?.[0]?.toLowerCase() === 'code' ? grid.slice(1) : grid;
  const httpColumn = /^\d{3}$/.test(data[0]?.[1] ?? '');
  const rows: Row[] = [];
  for (const cells of data) {
    if (httpColumn) {
      const code = cells[0]?.match(/^([A-Z][A-Z0-9_]*)/)?.[1];
      if (!code) continue;
      rows.push({
        code,
        status: Number(cells[1]),
        details: cells[2] ?? '',
        keys: keysOf(cells[3] ?? ''),
      });
      continue;
    }
    const matched = cells[0]?.match(/^([A-Z][A-Z0-9_]*)(?:\s*\((\d+)\))?/);
    if (!matched?.[1]) continue;
    rows.push({
      code: matched[1],
      status: matched[2] ? Number(matched[2]) : null,
      details: cells[1] ?? '',
      keys: keysOf(cells[3] ?? ''),
    });
  }
  return rows;
}

/** Appendix F notes that name a code. Partial: only the codes the note states. */
function parseAppendix(md: string): Row[] {
  const section = sliceSection(md, '## 附录 F');
  const grid = tableLines(section);
  const data = grid[0]?.[0]?.toLowerCase() === 'key' ? grid.slice(1) : grid;
  const rows: Row[] = [];
  for (const cells of data) {
    const key = cells[0] ?? '';
    if (!/^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/.test(key)) continue;
    const note = cells[2] ?? '';
    const codes = [...note.matchAll(/\b([A-Z][A-Z0-9_]{2,})\b/g)].map((match) => match[1] ?? '');
    if (codes.length === 0) continue;
    const reason = note.match(/details\.reason=([A-Za-z0-9_]+)/)?.[1];
    const scope = note.match(/details\.scope=([A-Za-z0-9_]+)/)?.[1];
    const details = [reason ? `reason=${reason}` : '', scope ? `scope=${scope}` : '']
      .filter(Boolean)
      .join('；');
    for (const code of codes) {
      if (code) rows.push({ code, status: null, details, keys: [key] });
    }
  }
  return rows;
}

function read(abs: string): string {
  return fs.readFileSync(abs, 'utf8');
}

function findSource(): Source | null {
  const files: string[] = [];
  walk(REPO, files);
  const design = files
    .filter((abs) => path.basename(abs) === '错误码-UI对照表.md')
    .sort((a, b) => rel(a).localeCompare(rel(b)));
  const designFile = design[0];
  if (designFile) {
    return { kind: 'table', file: rel(designFile), rows: parseErrorTable(read(designFile)) };
  }
  const spec = path.join(REPO, 'docs/spec/error-codes.md');
  if (fs.existsSync(spec)) {
    const rows = parseErrorTable(read(spec));
    if (rows.length > 0) return { kind: 'table', file: rel(spec), rows };
  }
  const prd = files
    .filter((abs) => abs.endsWith('.md'))
    .map((abs) => ({ abs, text: read(abs) }))
    .find((item) => item.text.includes('## 附录 F'));
  if (!prd) return null;
  return { kind: 'appendix', file: rel(prd.abs), rows: parseAppendix(prd.text) };
}

function sameKeys(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((key, index) => key === right[index]);
}

function tableDiffs(rows: readonly Row[]): string[] {
  const diffs: string[] = [];
  const seen = new Set<number>();
  for (const row of rows) {
    const index = ERROR_TABLE.findIndex(
      (mapped, mappedIndex) =>
        !seen.has(mappedIndex) &&
        mapped.code === row.code &&
        mapped.status === row.status &&
        mapped.details === row.details,
    );
    if (index < 0) {
      diffs.push(`${row.code}: table row missing in error-map (${row.details})`);
      continue;
    }
    seen.add(index);
    const mapped = ERROR_TABLE[index];
    if (!mapped || !sameKeys(row.keys, mapped.keys)) {
      diffs.push(
        `${row.code}: table [${row.keys.join('、')}] error-map [${mapped?.keys.join('、') ?? ''}] (${row.details})`,
      );
    }
  }
  ERROR_TABLE.forEach((mapped, index) => {
    if (!seen.has(index)) {
      diffs.push(`${mapped.code}: error-map row missing in table (${mapped.details})`);
    }
  });
  return diffs;
}

function appendixDiffs(rows: readonly Row[]): string[] {
  const diffs: string[] = [];
  for (const row of rows) {
    const key = row.keys[0] ?? '';
    const hit = ERROR_TABLE.some(
      (mapped) =>
        mapped.code === row.code &&
        mapped.keys.some((item) => item === key) &&
        (row.details === '' || mapped.details.includes(row.details)),
    );
    if (!hit) {
      diffs.push(
        `${row.code}: Appendix F ${key} (${row.details || 'no details'}) not in error-map`,
      );
    }
  }
  return diffs;
}

function listedCodes(lines: readonly string[]): string {
  const codes = [...new Set(lines.map((line) => line.split(':')[0] ?? line))];
  return codes.join(', ');
}

const NON_EXPORT: ErrorContext[] = [
  'default',
  'prep',
  'resume',
  'qa',
  'ppt',
  'organize',
  'space',
  'job_cards',
];

describe('error code UI table', () => {
  const source = findSource();

  it('AC error code UI table: each code maps to the same keys as error-map', () => {
    expect(source, 'no design-v7 table copy and no PRD Appendix F').not.toBeNull();
    if (!source) return;
    const diffs = source.kind === 'table' ? tableDiffs(source.rows) : appendixDiffs(source.rows);
    expect(source.rows.length, source.file).toBeGreaterThan(0);
    expect(diffs, `diff codes: ${listedCodes(diffs)} (${source.file})`).toEqual([]);
  });

  it('AC error code UI table: GONE empty or unknown reason is common.expired except the export page', () => {
    const probes: {
      ctx: ErrorContext;
      details?: Record<string, unknown>;
      key: string;
      label: string;
    }[] = [];
    for (const ctx of NON_EXPORT) {
      probes.push({ ctx, key: 'common.expired', label: `${ctx} empty` });
      probes.push({
        ctx,
        details: {},
        key: 'common.expired',
        label: `${ctx} empty details`,
      });
      probes.push({
        ctx,
        details: { reason: '' },
        key: 'common.expired',
        label: `${ctx} blank reason`,
      });
      for (const reason of ['unknown', 'expired', 'other']) {
        probes.push({
          ctx,
          details: { reason },
          key: 'common.expired',
          label: `${ctx} reason=${reason}`,
        });
      }
    }
    for (const reason of [undefined, '', 'unknown', 'expired', 'other'] as const) {
      probes.push({
        ctx: 'export',
        details: reason === undefined ? undefined : { reason },
        key: 'export.link_expired',
        label: `export ${reason === undefined ? 'empty' : `reason=${reason || '(blank)'}`}`,
      });
    }
    probes.push({
      ctx: 'export',
      details: { reason: 'file_deleted' },
      key: 'ppt.file_deleted',
      label: 'export reason=file_deleted',
    });
    probes.push({
      ctx: 'ppt',
      details: { reason: 'entry_closed' },
      key: 'ppt.link_expired',
      label: 'ppt reason=entry_closed',
    });

    const diffs = probes.flatMap((probe) => {
      const actual = resolveError(
        { code: 'GONE', message: '', details: probe.details },
        probe.ctx,
      ).key;
      return actual === probe.key
        ? []
        : [`GONE: ${probe.label} expected ${probe.key} got ${actual}`];
    });
    expect(diffs, `diff codes: ${listedCodes(diffs)}`).toEqual([]);
  });
});
