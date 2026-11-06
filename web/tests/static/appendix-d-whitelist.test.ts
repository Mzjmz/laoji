/** T53-04 附录 D 与白名单静态对账。只读。冻结表 fixtures/appendix-d-events.md；本机有 PRD 时逐格核对。 */
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { EVENT_WHITELIST, type EventSource } from '@/server/kb/events/whitelist';

type AppendixEvent = { name: string; source: EventSource; props: string[] };
type PropGap = { name: string; props: string[] };
type SourceGap = { name: string; appendix: EventSource; whitelist: EventSource };

/** T53-01 合入并写入这条事件后，删掉本表，并删掉「仍未写」断言。 */
const SERVER_WRITE_ALLOW: Record<string, string> = {
  j14_free_regen_used: 'T53-01',
};

const NAME_ARG: Record<string, number> = {
  trackServerEvent: 2,
  emitServerEvent: 2,
  trackPrepEvent: 2,
  runTracked: 1,
  trackCreated: 1,
  trackQuota: 1,
};

const WEB = path.resolve(__dirname, '../..');
const FROZEN_PATH = path.join(__dirname, 'fixtures/appendix-d-events.md');
const IDENT = /[a-z][a-z0-9_]*/g;
const CJK = /[\u4e00-\u9fff]/;

function stripNotes(input: string): string {
  let text = input;
  for (let i = 0; i < 8; i++) {
    const next = text.replace(/（[^（）]*）/g, '').replace(/\([^()]*\)/g, '');
    if (next === text) return text;
    text = next;
  }
  throw new Error(`附录 D 括号没有配平: ${input}`);
}

function idents(segment: string): string[] {
  return [...segment.matchAll(IDENT)].map((match) => match[0]);
}

function uniq(items: readonly string[]): string[] {
  const out: string[] = [];
  for (const item of items) if (!out.includes(item)) out.push(item);
  return out;
}

function splitRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

function tableRows(md: string): string[][] {
  return md
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith('|') && !/^\|\s*-+/.test(line))
    .map(splitRow)
    .filter((cells) => cells.length >= 3 && cells[0] !== '事件' && cells[0] !== '');
}

function eventNames(cell: string): string[] {
  const names = stripNotes(cell)
    .split('/')
    .map((part) => part.trim())
    .filter((part) => part !== '');
  if (names.some((name) => !/^[a-z][a-z0-9_]*$/.test(name))) {
    throw new Error(`附录 D 事件名无法识别: ${cell}`);
  }
  return names;
}

function sourceOf(part: string): EventSource {
  const client = part.includes('前端');
  const server = part.includes('服务端');
  if (client && server) return 'both';
  if (server) return 'server';
  if (client) return 'client';
  throw new Error(`附录 D 上报方无法识别: ${part}`);
}

function sourcesFor(cell: string, count: number): EventSource[] {
  const parts = cell
    .split('/')
    .map((part) => part.trim())
    .filter((part) => part !== '');
  if (parts.length === 1) return Array.from({ length: count }, () => sourceOf(parts[0]));
  if (parts.length === count) return parts.map(sourceOf);
  throw new Error(`附录 D 上报方数量 ${parts.length} 与事件数 ${count} 不一致: ${cell}`);
}

/** 「；」分开两事件属性（首段只有一个标识符时）。「X 另带 Y」追加。含汉字的后段是说明。 */
function propsFor(cell: string, names: string[]): Map<string, string[]> {
  const segments = stripNotes(cell)
    .split('；')
    .map((part) => part.trim())
    .filter((part) => part !== '');
  const extra = new Map<string, string[]>();
  const rest: string[][] = [];
  for (const segment of segments) {
    const added = segment.match(/^([a-z][a-z0-9_]*)\s*另带\s*(.*)$/);
    if (added && names.includes(added[1])) {
      extra.set(added[1], idents(added[2]));
      continue;
    }
    if (CJK.test(segment)) continue;
    rest.push(idents(segment));
  }
  const pairwise = rest.length === names.length && rest.length > 1 && rest[0].length === 1;
  const out = new Map<string, string[]>();
  names.forEach((name, index) => {
    const base = pairwise ? rest[index] : rest.flat();
    out.set(name, uniq([...base, ...(extra.get(name) ?? [])]));
  });
  return out;
}

function parseAppendix(md: string): AppendixEvent[] {
  const events: AppendixEvent[] = [];
  for (const cells of tableRows(md)) {
    const names = eventNames(cells[0]);
    const sources = sourcesFor(cells[2], names.length);
    const props = propsFor(cells[1], names);
    names.forEach((name, index) => {
      const rowProps = props.get(name) ?? [];
      if (rowProps.length === 0) throw new Error(`附录 D ${name} 没有属性`);
      events.push({ name, source: sources[index], props: rowProps });
    });
  }
  const seen = new Set<string>();
  for (const event of events) {
    if (seen.has(event.name)) throw new Error(`附录 D 事件名重复: ${event.name}`);
    seen.add(event.name);
  }
  return events;
}

function appendixTable(md: string): string[][] {
  const start = md.indexOf('## 附录 D');
  if (start < 0) throw new Error('PRD 没有附录 D');
  const rest = md.slice(start);
  const ops = rest.indexOf('**运营每日');
  const section = ops < 0 ? rest : rest.slice(0, ops);
  return tableRows(section);
}

function findPrd(): string | null {
  const rel = path.join('docs', 'prd', '当前版', 'PRD-v2.7.md');
  let dir = path.resolve(WEB, '..');
  for (let i = 0; i < 4; i++) {
    const candidate = path.join(dir, rel);
    if (fs.existsSync(candidate)) return candidate;
    dir = path.dirname(dir);
  }
  return null;
}

function walk(dir: string, out: string[], skip: (abs: string) => boolean): void {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === 'node_modules' || ent.name === '.next') continue;
    const abs = path.join(dir, ent.name);
    if (skip(abs)) continue;
    if (ent.isDirectory()) walk(abs, out, skip);
    else if (/\.(?:ts|tsx)$/.test(ent.name) && !ent.name.endsWith('.d.ts')) out.push(abs);
  }
}

function literal(node: ts.Expression): string | null {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  return null;
}

function callee(node: ts.LeftHandSideExpression): string | null {
  if (ts.isIdentifier(node)) return node.text;
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  return null;
}

function eventNameFromCall(node: ts.CallExpression): string | null {
  const name = node.expression && callee(node.expression);
  if (!name) return null;
  if (name === 'insertEvent') {
    const arg = node.arguments[0];
    if (!arg || !ts.isObjectLiteralExpression(arg)) return null;
    for (const prop of arg.properties) {
      if (!ts.isPropertyAssignment(prop)) continue;
      if (!ts.isIdentifier(prop.name) || prop.name.text !== 'name') continue;
      return literal(prop.initializer);
    }
    return null;
  }
  const index = NAME_ARG[name];
  if (index === undefined) return null;
  const arg = node.arguments[index];
  return arg ? literal(arg) : null;
}

function writtenNames(files: string[], clientTrack: boolean): Set<string> {
  const names = new Set<string>();
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        const called = callee(node.expression);
        if (clientTrack && called === 'track') {
          const arg = node.arguments[0];
          const value = arg ? literal(arg) : null;
          if (value) names.add(value);
        }
        const event = eventNameFromCall(node);
        if (event) names.add(event);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return names;
}

function sorted(items: Iterable<string>): string[] {
  return [...items].sort();
}

function byName(events: AppendixEvent[], name: string): AppendixEvent {
  const event = events.find((row) => row.name === name);
  if (!event) throw new Error(`冻结表没有 ${name}`);
  return event;
}

const appendix = parseAppendix(fs.readFileSync(FROZEN_PATH, 'utf8'));
const appendixByName = new Map(appendix.map((event) => [event.name, event]));
const whitelistNames = Object.keys(EVENT_WHITELIST);
const missing = sorted(
  appendix.map((event) => event.name).filter((name) => !EVENT_WHITELIST[name]),
);
const extra = sorted(whitelistNames.filter((name) => !appendixByName.has(name)));

const propMissing: PropGap[] = [];
const propExtra: PropGap[] = [];
const sourceDiff: SourceGap[] = [];
for (const event of appendix) {
  const spec = EVENT_WHITELIST[event.name];
  if (!spec) continue;
  const allowed = new Set(spec.props);
  const wanted = new Set(event.props);
  const miss = sorted([...wanted].filter((prop) => !allowed.has(prop)));
  const more = sorted([...allowed].filter((prop) => !wanted.has(prop)));
  if (miss.length) propMissing.push({ name: event.name, props: miss });
  if (more.length) propExtra.push({ name: event.name, props: more });
  if (spec.source !== event.source) {
    sourceDiff.push({ name: event.name, appendix: event.source, whitelist: spec.source });
  }
}

const serverFiles: string[] = [];
walk(path.join(WEB, 'src/server'), serverFiles, () => false);
const serverWrites = writtenNames(serverFiles, false);
const clientFiles: string[] = [];
walk(path.join(WEB, 'src'), clientFiles, (abs) => {
  const rel = path.relative(path.join(WEB, 'src'), abs);
  return (
    rel === 'server' ||
    rel.startsWith(`server${path.sep}`) ||
    rel === 'mocks' ||
    rel.startsWith(`mocks${path.sep}`)
  );
});
const clientWrites = writtenNames(clientFiles, true);

const serverWhitelist = sorted(
  whitelistNames.filter((name) => {
    const source = EVENT_WHITELIST[name].source;
    return source === 'server' || source === 'both';
  }),
);
const serverUnwritten = serverWhitelist.filter((name) => !serverWrites.has(name));
const clientWhitelist = whitelistNames.filter((name) => EVENT_WHITELIST[name].source === 'client');
const clientUnwritten = sorted(clientWhitelist.filter((name) => !clientWrites.has(name)));

describe('T53-04 附录 D 与白名单', () => {
  it('本机 PRD 附录 D 事件表与冻结表逐格一致', () => {
    const live = findPrd();
    if (!live) return;
    const frozen = tableRows(fs.readFileSync(FROZEN_PATH, 'utf8'));
    expect(appendixTable(fs.readFileSync(live, 'utf8'))).toEqual(frozen);
  });

  it('解析附录 D 的事件名、属性和上报方', () => {
    expect(appendix).toHaveLength(43);
    const pin: Record<string, { source?: EventSource; props: string[] }> = {
      ppt_step_enter: { source: 'client', props: ['step'] },
      ppt_generate: {
        source: 'server',
        props: ['page_count', 'template_id', 'success', 'duration_ms'],
      },
      question_expand: { props: ['category'] },
      question_mark: { props: ['status'] },
      jd_analyze_done: { props: ['job_card_id', 'duration_ms', 'skill_count', 'fail_reason'] },
      jd_analyze_fail: { props: ['job_card_id', 'duration_ms', 'skill_count', 'fail_reason'] },
      jd_analyze_step_retry: { props: ['step', 'fail_reason', 'job_card_id'] },
      reading_to_kb: { props: ['entry_count'] },
      export_md: { props: ['scope', 'entry_count', 'success'] },
      late_result_discarded: { props: ['job_card_id', 'kind', 'step'] },
      j14_free_regen_used: { source: 'server', props: ['job_card_id'] },
      space_create: { props: ['type'] },
      login_code_send: { props: ['result', 'email_domain'] },
    };
    for (const [name, want] of Object.entries(pin)) {
      const event = byName(appendix, name);
      expect(event.props, name).toEqual(want.props);
      if (want.source) expect(event.source, name).toBe(want.source);
    }
  });

  it('输出缺失与多余清单', () => {
    expect(missing).toEqual(['achievement_placeholder_click', 'quota_blocked_click']);
    // cite_invalid 在 PRD §4 与 AC-08-9，不在附录 D 事件表。需 PRD 更新，不改白名单。
    expect(extra).toEqual(['cite_invalid']);
    expect(propMissing).toEqual([{ name: 'late_result_discarded', props: ['kind'] }]);
    expect(propExtra).toEqual([
      { name: 'question_expand', props: ['status'] },
      { name: 'question_mark', props: ['category'] },
    ]);
    // svc-events.test.ts 锁定 ppt_generate 客户端可上报，白名单保持 both。
    expect(sourceDiff).toEqual([{ name: 'ppt_generate', appendix: 'server', whitelist: 'both' }]);
    expect(clientUnwritten).toEqual([]);
  });

  it('服务端未写只放过 j14_free_regen_used（T53-01）', () => {
    const outside = sorted(serverUnwritten.filter((name) => !(name in SERVER_WRITE_ALLOW)));
    expect(outside).toEqual(['jd_analyze_done']);
    expect(SERVER_WRITE_ALLOW).toEqual({ j14_free_regen_used: 'T53-01' });
    expect(serverWrites.has('j14_free_regen_used')).toBe(false);
    expect(serverUnwritten).toContain('j14_free_regen_used');
  });

  // DEFECT: 附录 D 有 quota_blocked_click。白名单没有，POST /events 会丢掉。前端也没有 track()。不改产品代码。
  it.fails('DEFECT quota_blocked_click 不在 EVENT_WHITELIST', () => {
    expect(EVENT_WHITELIST.quota_blocked_click).toBeDefined();
  });

  // DEFECT: 附录 D 有 achievement_placeholder_click。白名单没有，POST /events 会丢掉。前端也没有 track()。不改产品代码。
  it.fails('DEFECT achievement_placeholder_click 不在 EVENT_WHITELIST', () => {
    expect(EVENT_WHITELIST.achievement_placeholder_click).toBeDefined();
  });

  // DEFECT: 附录 D 的 late_result_discarded 含 kind。白名单只有 job_card_id、step，kind 会被丢掉。不改产品代码。
  it.fails('DEFECT late_result_discarded 白名单缺少 kind', () => {
    expect([...(EVENT_WHITELIST.late_result_discarded?.props ?? [])]).toContain('kind');
  });

  // DEFECT: 附录 D 与白名单都有 jd_analyze_done。web/src/server 没有写入。不改产品代码。
  it.fails('DEFECT jd_analyze_done 服务端未写', () => {
    expect(serverWrites.has('jd_analyze_done')).toBe(true);
  });
});
