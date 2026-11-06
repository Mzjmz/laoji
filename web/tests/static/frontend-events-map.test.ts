/**
 * T54-03：FRONTEND_EVENTS 与 web/src 里的 track('…') 对上 docs/qa/events-map.md。
 * 只读文件。不改业务行为，不新增事件名，不读服务端 whitelist。
 */
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { FRONTEND_EVENTS, type FrontendEvent } from '@/lib/track';

const ROOT = path.resolve(__dirname, '../../..');
const WEB = path.resolve(__dirname, '../..');
const SRC = path.join(WEB, 'src');
const MAP = path.join(ROOT, 'docs/qa/events-map.md');

/** 仍无调用点时，Missing 表必须写明的后续单号。接上调用点后再从地图删掉。 */
const AWAITING: Record<string, string> = {
  quota_blocked_click: 'T54-04',
  achievement_placeholder_click: 'T54-05',
};

export type TrackCall = { file: string; line: number; name: string | null };

type MapRow = {
  event: string;
  status: string;
  page: string;
  component: string;
  props: string;
};

type MissingRow = { event: string; status: string; followUp: string };

function unwrap(expr: ts.Expression): ts.Expression {
  if (ts.isParenthesizedExpression(expr)) return unwrap(expr.expression);
  if (ts.isAsExpression(expr) || ts.isSatisfiesExpression(expr)) return unwrap(expr.expression);
  return expr;
}

function lineOf(sf: ts.SourceFile, node: ts.Node): number {
  return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
}

function literalName(arg: ts.Expression | undefined): string | null {
  if (!arg) return null;
  const expr = unwrap(arg);
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) return expr.text;
  return null;
}

/**
 * callee 标识符必须是 track。定义、注释和 obj.track 不算。
 * 第一参不是字面量时 name 为 null。
 */
export function scanTrackCalls(file: string, text: string): TrackCall[] {
  const kind = /\.(tsx|jsx)$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  const hits: TrackCall[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const callee = unwrap(node.expression);
      if (ts.isIdentifier(callee) && callee.text === 'track') {
        hits.push({ file, line: lineOf(sf, node), name: literalName(node.arguments[0]) });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return hits;
}

/** 读 web/src。路径相对仓库根，用正斜杠。 */
export function loadTrackCalls(srcDir = SRC): TrackCall[] {
  const hits: TrackCall[] = [];
  const walk = (abs: string) => {
    for (const ent of fs.readdirSync(abs, { withFileTypes: true })) {
      if (ent.name === 'node_modules' || ent.name === '.next') continue;
      const child = path.join(abs, ent.name);
      if (ent.isDirectory()) {
        walk(child);
        continue;
      }
      if (!ent.isFile() || !/\.(?:[cm]?tsx?|jsx?)$/.test(ent.name)) continue;
      const text = fs.readFileSync(child, 'utf8');
      if (!/track\s*\(/.test(text)) continue;
      const rel = path.relative(ROOT, child).replaceAll('\\', '/');
      hits.push(...scanTrackCalls(rel, text));
    }
  };
  walk(srcDir);
  hits.sort(
    (a, b) =>
      a.file.localeCompare(b.file) || a.line - b.line || (a.name ?? '').localeCompare(b.name ?? ''),
  );
  return hits;
}

function section(md: string, heading: string): string {
  const marker = `\n${heading}\n`;
  const start = md.startsWith(`${heading}\n`) ? 0 : md.indexOf(marker);
  if (start < 0) throw new Error(`events-map 没有 ${heading}`);
  const from = start === 0 ? heading.length : start + marker.length;
  const rest = md.slice(from);
  const next = rest.search(/\n## /);
  return next < 0 ? rest : rest.slice(0, next);
}

function cellsOf(line: string): string[] {
  return line
    .split('|')
    .slice(1, -1)
    .map((cell) => cell.trim());
}

function isRule(cells: string[]): boolean {
  return cells.length > 0 && cells.every((cell) => /^:?-+:?$/.test(cell));
}

function table(sectionText: string): string[][] {
  const rows: string[][] = [];
  for (const line of sectionText.split(/\r?\n/)) {
    if (!line.startsWith('|')) continue;
    const cells = cellsOf(line);
    if (isRule(cells) || cells[0] === 'event') continue;
    rows.push(cells);
  }
  return rows;
}

function mapRows(md: string): MapRow[] {
  return table(section(md, '## Map')).map((cells) => {
    if (cells.length < 5 || !cells[0] || !cells[1] || !cells[2] || !cells[3] || !cells[4]) {
      throw new Error(`Map 行不完整: ${cells.join(' | ')}`);
    }
    return {
      event: cells[0],
      status: cells[1],
      page: cells[2],
      component: cells[3],
      props: cells[4],
    };
  });
}

function missingRows(md: string): MissingRow[] {
  return table(section(md, '## Missing')).map((cells) => {
    if (cells.length < 3 || !cells[0] || !cells[1] || !cells[2]) {
      throw new Error(`Missing 行不完整: ${cells.join(' | ')}`);
    }
    return { event: cells[0], status: cells[1], followUp: cells[2] };
  });
}

function citedFiles(component: string): string[] {
  return [...component.matchAll(/`(web\/src\/[^`]+)`/g)].map((match) => match[1] ?? '');
}

function propsOf(cell: string): string[] {
  return cell
    .split('、')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

function where(hit: TrackCall): string {
  return `${hit.file}:${hit.line} ${hit.name ?? '(dynamic)'}`;
}

describe('T54-03 前端事件地图', () => {
  it('字面量调用算调用点，定义、注释和 obj.track 不算', () => {
    const text = [
      "// track('not_an_event')",
      'export function track(name: string) { return name; }',
      "track('page_view', { page: '/' });",
      'track("search");',
      'track(`ppt_step_enter`);',
      'track(name);',
      "obj.track('login_click');",
    ].join('\n');
    expect(scanTrackCalls('web/src/fixture.ts', text)).toEqual([
      { file: 'web/src/fixture.ts', line: 3, name: 'page_view' },
      { file: 'web/src/fixture.ts', line: 4, name: 'search' },
      { file: 'web/src/fixture.ts', line: 5, name: 'ppt_step_enter' },
      { file: 'web/src/fixture.ts', line: 6, name: null },
    ]);
  });

  it('15 个白名单事件都在地图里，无调用点的名字都在 Missing', () => {
    const names = Object.keys(FRONTEND_EVENTS);
    expect(names).toHaveLength(15);
    const hits = loadTrackCalls();
    const dynamic = hits.filter((hit) => hit.name === null);
    const literals = hits.filter((hit): hit is TrackCall & { name: string } => hit.name !== null);
    expect(dynamic.map(where)).toEqual([]);
    const unknown = literals.filter((hit) => !(hit.name in FRONTEND_EVENTS));
    expect(unknown.map(where)).toEqual([]);

    const filesByName = new Map<string, string[]>();
    for (const hit of literals) {
      const files = filesByName.get(hit.name) ?? [];
      if (!files.includes(hit.file)) files.push(hit.file);
      filesByName.set(hit.name, files);
    }

    const md = fs.readFileSync(MAP, 'utf8');
    const rows = mapRows(md);
    expect(rows.map((row) => row.event)).toEqual(names);

    for (const row of rows) {
      const event = row.event as FrontendEvent;
      expect(propsOf(row.props)).toEqual([...FRONTEND_EVENTS[event]]);
      expect(row.page.length).toBeGreaterThan(0);
      for (const file of citedFiles(row.component)) {
        expect(fs.existsSync(path.join(ROOT, file)), file).toBe(true);
      }
      const files = (filesByName.get(row.event) ?? []).slice().sort();
      if (files.length === 0) {
        expect(['missing', 'awaiting']).toContain(row.status);
      } else {
        expect(row.status).toBe('wired');
        expect(citedFiles(row.component).slice().sort()).toEqual(files);
      }
    }

    const absent = names.filter((name) => (filesByName.get(name) ?? []).length === 0);
    const missing = missingRows(md);
    expect(missing.map((row) => row.event)).toEqual(absent);
    for (const row of missing) {
      const mapped = rows.find((item) => item.event === row.event);
      expect(mapped?.status).toBe(row.status);
      expect(['missing', 'awaiting']).toContain(row.status);
      if (row.status === 'awaiting') expect(row.followUp).toMatch(/^T\d+-\d+/);
      const ticket = AWAITING[row.event];
      if (ticket) {
        expect(row.status).toBe('awaiting');
        expect(row.followUp).toBe(ticket);
      }
    }
  });
});
