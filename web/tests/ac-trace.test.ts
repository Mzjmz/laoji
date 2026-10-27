import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '../..');
const TRACE = path.join(ROOT, 'docs/test/ac-trace.md');
const TESTS = path.join(ROOT, 'web/tests');

/** Appendix E of PRD v2.7.1, in table order. Void ids stay out. */
const EXPECTED = [
  'AC-01-1',
  'AC-01-2',
  'AC-01-3',
  'AC-01-4',
  'AC-01-5',
  'AC-01-6',
  'AC-01-7',
  'AC-01-8',
  'AC-01-9',
  'AC-01-10',
  'AC-01-11',
  'AC-02-0',
  'AC-02-1',
  'AC-03-1',
  'AC-03-2',
  'AC-03-3',
  'AC-03-4',
  'AC-04-1',
  'AC-04-2',
  'AC-04-3',
  'AC-04-4',
  'AC-04-5',
  'AC-04-6',
  'AC-05-1',
  'AC-05-2',
  'AC-05-3',
  'AC-05-4',
  'AC-05-5',
  'AC-06-1',
  'AC-06-2',
  'AC-06-3',
  'AC-06-4',
  'AC-06-5',
  'AC-06-6',
  'AC-07-1',
  'AC-07-2',
  'AC-07-3',
  'AC-07-4',
  'AC-07-5',
  'AC-08-1',
  'AC-08-2',
  'AC-08-3',
  'AC-08-4',
  'AC-08-5',
  'AC-08-6',
  'AC-08-7',
  'AC-08-8',
  'AC-08-9',
  'AC-09-1',
  'AC-09-2',
  'AC-09-3',
  'AC-09-4',
  'AC-09-5a',
  'AC-09-5b',
  'AC-09-6',
  'AC-09-7',
  'AC-09-8',
  'AC-09-9',
  'AC-09-10a',
  'AC-09-10b',
  'AC-09-11',
  'AC-09-12',
  'AC-09-13',
  'AC-09-14',
  'AC-09-15',
  'AC-09-16',
  'AC-09-17a',
  'AC-09-17b',
  'AC-09-18',
  'AC-09-19',
  'AC-09-20',
  'AC-09-21',
  'AC-09-22',
  'AC-09-23',
  'AC-09-24',
  'AC-09-25',
  'AC-09-26',
  'AC-09-27',
  'AC-09-28',
  'AC-09-29',
  'AC-09-30',
  'AC-09-31',
  'AC-09-32',
  'AC-09-33',
  'AC-09-34',
  'AC-09-35',
  'AC-09-36',
  'AC-09-37',
  'AC-09-38a',
  'AC-09-38b',
  'AC-09-39',
  'AC-09-40',
  'AC-09-41',
  'AC-09-42',
  'AC-09-43',
  'AC-09-44',
  'AC-09-47',
  'AC-09-48',
  'AC-09-49',
  'AC-09-50',
  'AC-09-51',
  'AC-09-52',
  'AC-09-53',
  'AC-10-1',
  'AC-10-2',
  'AC-10-3',
  'AC-10-4',
  'AC-11-1',
  'AC-11-2',
  'AC-11-3',
  'AC-12-1',
  'AC-12-2',
  'AC-12-3',
  'AC-12-4',
  'AC-12-5',
  'AC-12-6',
  'AC-12-7',
  'AC-12-8',
  'AC-12-9',
  'AC-12-10',
  'AC-12-11',
  'AC-12-12',
  'AC-13-1',
  'AC-13-2',
  'AC-14-1',
  'AC-14-2',
  'AC-14-3',
  'AC-14-4',
  'AC-14-5',
  'AC-15-1',
  'AC-15-2',
  'AC-15-3',
  'AC-15-4',
  'AC-16-1',
  'AC-16-2',
  'AC-16-3',
  'AC-16-5',
  'AC-16-6',
  'AC-16-7',
  'AC-16-8',
  'AC-16-9',
  'AC-16-10',
  'AC-G-1',
  'AC-G-2',
  'AC-G-3',
  'AC-G-4',
  'AC-G-5',
  'AC-G-6',
  'AC-G-7',
  'AC-G-8',
  'AC-G-9',
  'AC-G-10',
  'AC-G-11',
  'AC-G-12',
  'AC-G-13',
  'AC-G-14',
  'AC-G-15',
  'AC-G-16',
  'AC-G-17',
  'AC-G-18',
  'AC-OPS-1',
  'AC-OPS-2',
  'AC-G-19',
  'AC-V-1',
];

/** PRD asks for a mock, fixture, or staging check, and web/tests has no tag. */
const NOT_IMPLEMENTED = [
  'AC-09-3',
  'AC-09-10b',
  'AC-09-14',
  'AC-09-15',
  'AC-09-18',
  'AC-09-19',
  'AC-09-26',
  'AC-09-31',
  'AC-09-34',
  'AC-09-35',
  'AC-09-38a',
  'AC-09-38b',
  'AC-09-49',
  'AC-09-50',
  'AC-G-6',
  'AC-G-9',
  'AC-G-12',
  'AC-G-18',
];

const MANUAL = [
  'AC-06-6',
  'AC-07-2',
  'AC-09-7',
  'AC-09-20',
  'AC-09-28',
  'AC-16-9',
  'AC-G-14',
  'AC-OPS-1',
  'AC-OPS-2',
];

type Kind = 'automated' | 'manual' | 'not-implemented';

type Row = { id: string; kind: Kind; evidence: string };

const KINDS = new Set<Kind>(['automated', 'manual', 'not-implemented']);

function parseTrace(md: string): Row[] {
  const rows: Row[] = [];
  for (const line of md.split(/\r?\n/)) {
    if (!line.startsWith('| AC-')) continue;
    const cells = line
      .split('|')
      .slice(1, -1)
      .map((cell) => cell.trim());
    if (cells.length !== 3) throw new Error(`bad row: ${line}`);
    const [id, kind, evidence] = cells;
    if (!id || !kind || !evidence || !KINDS.has(kind as Kind)) throw new Error(`bad row: ${line}`);
    rows.push({ id, kind: kind as Kind, evidence });
  }
  return rows;
}

function walk(dir: string, out: string[]): void {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(full, out);
    else if (/\.(?:ts|tsx)$/.test(ent.name) && ent.name !== 'ac-trace.test.ts') out.push(full);
  }
}

function expandToken(token: string): string[] {
  const matched = token.match(/^(AC-(?:OPS|G|V|\d{2})-)(\d+[a-z]?(?:\/\d+[a-z]?)*)$/);
  if (!matched || !matched[1] || !matched[2]) return [token];
  return matched[2].split('/').map((part) => matched[1] + part);
}

/** Literal AC tags, plus slash shorthand such as AC-12-2/3. */
function refsIn(text: string): Set<string> {
  const ids = new Set<string>();
  const re = /AC-(?:OPS|G|V|\d{2})-\d+[a-z]?(?:\/\d+[a-z]?)*(?![A-Za-z0-9])/g;
  for (const matched of text.matchAll(re)) {
    for (const id of expandToken(matched[0])) ids.add(id);
  }
  return ids;
}

function scanTests(): Map<string, string[]> {
  const files: string[] = [];
  walk(TESTS, files);
  const hits = new Map<string, string[]>();
  for (const file of files) {
    const rel = path.relative(ROOT, file).replaceAll('\\', '/');
    for (const id of refsIn(fs.readFileSync(file, 'utf8'))) {
      const list = hits.get(id);
      if (list) list.push(rel);
      else hits.set(id, [rel]);
    }
  }
  return hits;
}

/** Q10-01..16 coverage that left the not-implemented whitelist. */
const PROMOTED = [
  'AC-12-5',
  'AC-12-6',
  'AC-12-7',
  'AC-12-10',
  'AC-G-1',
  'AC-G-2',
  'AC-G-19',
  'AC-15-2',
  'AC-15-4',
  'AC-09-21',
  'AC-09-30',
  'AC-09-33',
  'AC-09-44',
];

function parseCounts(md: string): Record<string, number> {
  const counts: Record<string, number> = {};
  let inCounts = false;
  for (const line of md.split(/\r?\n/)) {
    if (line.startsWith('## Counts')) {
      inCounts = true;
      continue;
    }
    if (!inCounts) continue;
    const matched = line.match(/^\| (automated|manual|not-implemented|total) \| (\d+) \|$/);
    if (!matched || !matched[1] || !matched[2]) continue;
    counts[matched[1]] = Number(matched[2]);
  }
  return counts;
}

function splitEvidence(evidence: string): { file: string; title: string } {
  const matched = evidence.match(/^(web\/tests\/.+?\.(?:ts|tsx)):(.+)$/);
  if (!matched || !matched[1] || !matched[2]) throw new Error(`bad evidence: ${evidence}`);
  return { file: matched[1], title: matched[2] };
}

describe('AC trace', () => {
  const md = fs.readFileSync(TRACE, 'utf8');
  const rows = parseTrace(md);
  const hits = scanTests();
  const expected = new Set(EXPECTED);

  it('lists each of the 164 PRD v2.7.x ids once, in appendix E order', () => {
    expect(rows.map((row) => row.id)).toEqual([...EXPECTED]);
    expect(new Set(EXPECTED).size).toBe(164);
  });

  it('marks automated only when a web/tests file references that AC tag', () => {
    const missing = rows.filter((row) => row.kind === 'automated' && !hits.has(row.id));
    expect(missing.map((row) => row.id)).toEqual([]);
    const tagged = [...hits.keys()].filter((id) => expected.has(id)).sort();
    const automated = rows
      .filter((row) => row.kind === 'automated')
      .map((row) => row.id)
      .sort();
    expect(tagged).toEqual(automated);
  });

  it('points each automated row at a case name in the file that carries the tag', () => {
    const bad: string[] = [];
    for (const row of rows) {
      if (row.kind !== 'automated') continue;
      const { file, title } = splitEvidence(row.evidence);
      const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
      if (!text.includes(title) || !refsIn(text).has(row.id)) bad.push(row.id);
    }
    expect(bad).toEqual([]);
  });

  it('whitelists not-implemented rows', () => {
    const marked = rows.filter((row) => row.kind === 'not-implemented').map((row) => row.id);
    expect(marked).toEqual([...NOT_IMPLEMENTED]);
    const leaked = marked.filter((id) => hits.has(id));
    expect(leaked).toEqual([]);
    for (const row of rows) {
      if (row.kind === 'not-implemented') expect(row.evidence).toBe('whitelist');
    }
  });

  it('keeps manual rows free of test tags', () => {
    const marked = rows.filter((row) => row.kind === 'manual').map((row) => row.id);
    expect(marked).toEqual([...MANUAL]);
    expect(marked.filter((id) => hits.has(id))).toEqual([]);
    for (const row of rows) {
      if (row.kind === 'manual') expect(row.evidence.startsWith('web/tests/')).toBe(false);
    }
  });

  it('AC-12-5 AC-12-6 AC-12-7 AC-12-10 AC-G-1 AC-G-2 AC-G-19 AC-15-2 AC-15-4 AC-09-21 AC-09-30 AC-09-33 AC-09-44 are automated and off the whitelist', () => {
    for (const id of PROMOTED) {
      expect(rows.find((row) => row.id === id)?.kind).toBe('automated');
      expect(NOT_IMPLEMENTED).not.toContain(id);
      expect(hits.has(id)).toBe(true);
    }
    expect(md.includes('白名单含 AC-12-5')).toBe(false);
  });

  it('counts automated, manual, and not-implemented rows', () => {
    const counts = parseCounts(md);
    const tally = (kind: Kind) => rows.filter((row) => row.kind === kind).length;
    expect(counts.automated).toBe(tally('automated'));
    expect(counts.manual).toBe(tally('manual'));
    expect(counts['not-implemented']).toBe(tally('not-implemented'));
    expect(counts.total).toBe(rows.length);
    expect(counts.total).toBe(164);
  });
});
