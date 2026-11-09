/**
 * Q29-02：静态上线门禁。只读 web/src。排除 mocks、generated、testConfig、internal/test。
 * (a) files.local、.local/、laoji.example。download.ts 的 SIGN_URL 仍在（Q27-02 #514），白名单保留。
 * (b) alg: 'none' 只允许 session.ts 的 mintAccess，同文件必须调用 isProductionEnv（Q29-01 #526，强断言）。
 * (c) 127.0.0.1 / localhost。前后 8/2 行内有非生产判断则放行。FALLBACK_URL 列入白名单。NODE_ENV 不算。
 */
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

type SourceText = { path: string; text: string };
type GateRule = 'placeholder' | 'alg-none' | 'loopback';
type GateHit = { rule: GateRule; file: string; line: number; symbol: string; excused: boolean };
type ProdAllow = { rule: GateRule; file: string; symbol: string; reason: string; taskId: string };

const NEARBY_BEFORE = 8;
const NEARBY_AFTER = 2;
const TASK_ID = /^Q\d{2}-\d{2}$/;
const SOURCE_EXT = /\.(?:[cm]?[jt]sx?|json)$/;
const PLACEHOLDERS: { id: string; re: RegExp }[] = [
  { id: 'files.local', re: /files\.local/i },
  { id: '.local/', re: /\.local\//i },
  { id: 'laoji.example', re: /laoji\.example/i },
];
const LOOPBACK = /127\.0\.0\.1|\blocalhost\b/i;
const RULES = new Set<GateRule>(['placeholder', 'alg-none', 'loopback']);

export const MAX_PROD_GATE_ALLOWLIST = 4;

function allowRow(line: string): ProdAllow {
  const [rule, file, symbol, taskId, reason] = line.split('|');
  if (!rule || !file || !symbol || !taskId || !reason || !RULES.has(rule as GateRule)) {
    throw new Error(`bad allowlist row: ${line}`);
  }
  return { rule: rule as GateRule, file, symbol, taskId, reason };
}

export const PROD_GATE_ALLOWLIST: readonly ProdAllow[] = [
  'placeholder|src/server/ppt/download.ts|files.local|Q27-02|Q27-02（#514）已合，SIGN_URL 仍含该主机',
  'placeholder|src/server/ppt/download.ts|.local/|Q27-02|Q27-02（#514）的 SIGN_URL 含此片段',
  'alg-none|src/server/auth/session.ts|mintAccess|Q29-01|Q29-01（#526）已合，生产拒绝自签',
  'loopback|src/server/auth/session.ts|FALLBACK_URL|Q29-02|本机 54321，旁边没有非生产判断',
].map(allowRow);

export function isExcludedProdPath(rel: string): boolean {
  const norm = rel.replaceAll('\\', '/');
  const parts = norm.split('/');
  if (parts.includes('mocks') || parts.includes('generated')) return true;
  if (norm.startsWith('src/server/testConfig/')) return true;
  return norm.startsWith('src/app/api/internal/test/');
}

function lineOf(sf: ts.SourceFile, node: ts.Node): number {
  return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
}

function parse(file: string, text: string): ts.SourceFile {
  const jsx = file.endsWith('.tsx') || file.endsWith('.jsx');
  return ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    jsx ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
}

function plainString(expr: ts.Expression): string | null {
  const value =
    ts.isAsExpression(expr) || ts.isParenthesizedExpression(expr) ? expr.expression : expr;
  if (ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value)) return value.text;
  return null;
}

function bindingName(node: ts.Node): string {
  const parent = node.parent;
  return parent && ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)
    ? parent.name.text
    : '';
}

function functionName(node: ts.Node): string {
  let current: ts.Node | undefined = node.parent;
  while (current) {
    if (
      (ts.isFunctionDeclaration(current) || ts.isMethodDeclaration(current)) &&
      current.name &&
      ts.isIdentifier(current.name)
    ) {
      return current.name.text;
    }
    current = current.parent;
  }
  return '';
}

function calleeName(expr: ts.Expression): string {
  if (ts.isIdentifier(expr)) return expr.text;
  return ts.isPropertyAccessExpression(expr) ? expr.name.text : '';
}

/** 调用才算。import { isProductionEnv } 和 NODE_ENV 都不算非生产判断。 */
function nonProdLines(sf: ts.SourceFile): number[] {
  const lines: number[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const name = calleeName(node.expression);
      if (name === 'isProductionEnv' || name === 'isNonProdAppEnv') lines.push(lineOf(sf, node));
    } else if (
      ts.isIdentifier(node) &&
      (node.text === 'APP_ENV' || node.text === 'VERCEL_ENV') &&
      !ts.isImportSpecifier(node.parent) &&
      !ts.isTypeNode(node.parent)
    ) {
      lines.push(lineOf(sf, node));
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return lines;
}

function pushText(
  out: GateHit[],
  file: string,
  line: number,
  text: string,
  symbol: string,
  checks: readonly number[],
) {
  for (const pattern of PLACEHOLDERS) {
    if (pattern.re.test(text))
      out.push({ rule: 'placeholder', file, line, symbol: pattern.id, excused: false });
  }
  if (!LOOPBACK.test(text)) return;
  const excused = checks.some((n) => n >= line - NEARBY_BEFORE && n <= line + NEARBY_AFTER);
  out.push({ rule: 'loopback', file, line, symbol, excused });
}

export function scanProdGate(files: readonly SourceText[]): GateHit[] {
  const out: GateHit[] = [];
  for (const file of files) {
    if (isExcludedProdPath(file.path)) continue;
    if (file.path.endsWith('.json')) {
      file.text.split('\n').forEach((raw, index) => {
        pushText(out, file.path, index + 1, raw, '', []);
        if (/"alg"\s*:\s*"none"/.test(raw)) {
          out.push({
            rule: 'alg-none',
            file: file.path,
            line: index + 1,
            symbol: '',
            excused: false,
          });
        }
      });
      continue;
    }
    const sf = parse(file.path, file.text);
    const checks = nonProdLines(sf);
    const visit = (node: ts.Node) => {
      const typed = !!node.parent && ts.isLiteralTypeNode(node.parent);
      if (!typed && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))) {
        pushText(out, file.path, lineOf(sf, node), node.text, bindingName(node), checks);
      } else if (ts.isTemplateExpression(node) || ts.isJsxText(node)) {
        const raw = ts.isJsxText(node)
          ? node.text
          : [node.head.text, ...node.templateSpans.map((span) => span.literal.text)].join('');
        pushText(out, file.path, lineOf(sf, node), raw, '', checks);
      }
      if (
        ts.isPropertyAssignment(node) &&
        (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) &&
        node.name.text === 'alg' &&
        plainString(node.initializer) === 'none'
      ) {
        out.push({
          rule: 'alg-none',
          file: file.path,
          line: lineOf(sf, node),
          symbol: functionName(node),
          excused: false,
        });
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  const rank = (hit: GateHit) => `${hit.file}\n${String(hit.line).padStart(6, '0')}\n${hit.symbol}`;
  out.sort((a, b) => rank(a).localeCompare(rank(b)));
  return out;
}

function matches(hit: GateHit, entry: ProdAllow): boolean {
  return hit.rule === entry.rule && hit.file === entry.file && hit.symbol === entry.symbol;
}

/** 没有落到白名单、也没有被附近的非生产判断放行。 */
export function unlistedProdHits(
  hits: readonly GateHit[],
  allowlist: readonly ProdAllow[] = PROD_GATE_ALLOWLIST,
): string[] {
  return hits
    .filter((hit) => !hit.excused && !allowlist.some((entry) => matches(hit, entry)))
    .map((hit) => `${hit.file}:${hit.line} ${hit.rule} ${hit.symbol || '(无绑定)'} 不在白名单`);
}

/** 白名单项已经没有对应命中。占位删掉后要删掉这一项。 */
export function staleAllowEntries(
  hits: readonly GateHit[],
  allowlist: readonly ProdAllow[] = PROD_GATE_ALLOWLIST,
): string[] {
  return allowlist
    .filter((entry) => !hits.some((hit) => !hit.excused && matches(hit, entry)))
    .map((entry) => `白名单 ${entry.file} ${entry.symbol}（${entry.taskId}）已没有命中`);
}

export function callsIsProductionEnv(text: string, file: string): boolean {
  let found = false;
  const visit = (node: ts.Node) => {
    if (!found && ts.isCallExpression(node) && calleeName(node.expression) === 'isProductionEnv')
      found = true;
    ts.forEachChild(node, visit);
  };
  visit(parse(file, text));
  return found;
}

/** 含 alg: 'none' 的文件必须调用 isProductionEnv。 */
export function algGuardFailures(files: readonly SourceText[], hits: readonly GateHit[]): string[] {
  const byFile = new Map(files.map((file) => [file.path, file]));
  const seen = new Set<string>();
  const out: string[] = [];
  for (const hit of hits) {
    if (hit.rule !== 'alg-none' || seen.has(hit.file)) continue;
    seen.add(hit.file);
    const source = byFile.get(hit.file);
    if (!source || !callsIsProductionEnv(source.text, source.path)) {
      out.push(`${hit.file} 含 alg: 'none'，同文件没有 isProductionEnv 调用`);
    }
  }
  return out;
}

export function loadProdSources(srcDir = path.resolve(__dirname, '../../src')): SourceText[] {
  const files: SourceText[] = [];
  const walk = (abs: string, rel: string) => {
    for (const ent of fs.readdirSync(abs, { withFileTypes: true })) {
      const child = rel ? `${rel}/${ent.name}` : ent.name;
      if (isExcludedProdPath(child)) continue;
      const absChild = path.join(abs, ent.name);
      if (ent.isDirectory()) {
        walk(absChild, child);
        continue;
      }
      if (!ent.isFile() || !SOURCE_EXT.test(ent.name) || ent.name.endsWith('.d.ts')) continue;
      files.push({ path: child.replaceAll('\\', '/'), text: fs.readFileSync(absChild, 'utf8') });
    }
  };
  walk(srcDir, 'src');
  files.sort((a, b) => a.path.localeCompare(b.path));
  return files;
}

function report(file: string, text: string): string {
  return unlistedProdHits(scanProdGate([{ path: file, text }])).join('\n');
}

describe('Q29-02 静态上线门禁', () => {
  it('白名单每项都有理由和任务号，条数等于上限', () => {
    expect(PROD_GATE_ALLOWLIST).toHaveLength(MAX_PROD_GATE_ALLOWLIST);
    const keys = new Set<string>();
    for (const entry of PROD_GATE_ALLOWLIST) {
      expect(entry.reason.trim().length).toBeGreaterThan(8);
      expect(entry.taskId).toMatch(TASK_ID);
      expect(entry.file.startsWith('src/') && !entry.file.includes('\\')).toBe(true);
      const key = `${entry.rule}|${entry.file}|${entry.symbol}`;
      expect(keys.has(key)).toBe(false);
      keys.add(key);
    }
    const download = PROD_GATE_ALLOWLIST.filter((entry) => entry.taskId === 'Q27-02');
    expect(download).toHaveLength(2);
    expect(download.every((entry) => entry.reason.includes('#514'))).toBe(true);
  });

  it('排除 mocks、generated、测试注入，往受检目录加占位域名会失败', () => {
    const skip = [
      'src/mocks/handlers.ts',
      'src/lib/generated/error-map.ts',
      'src/server/testConfig/env.ts',
      'src/app/api/internal/test/config/route.ts',
    ];
    expect(skip.every(isExcludedProdPath)).toBe(true);
    const gen = 'src/app/api/v1/ppt/projects/[projectId]/generate/route.ts';
    expect(isExcludedProdPath(gen)).toBe(false);
    const mock = scanProdGate([
      { path: 'src/mocks/bad.ts', text: "export const u = 'https://laoji.example';" },
    ]);
    expect(mock).toEqual([]);
    const host = "export const host = 'https://laoji.example/api';";
    for (const file of [
      'src/app/bad.ts',
      'src/lib/bad.ts',
      'src/components/bad.tsx',
      'src/server/ppt/bad.ts',
    ]) {
      expect(report(file, host)).toContain(file);
    }
    const mixed = [
      '// files.local',
      'type Host = "files.local";',
      'export const sign = "https://files.local/ppt";',
      'export const mail = `a@laoji.example`;',
      'export const cdn = "https://cdn.local/app";',
    ].join('\n');
    const got = report('src/lib/bad.ts', mixed);
    expect(got.includes(':1 ')).toBe(false);
    expect(got.includes(':2 ')).toBe(false);
    expect(got.match(/placeholder/g)).toHaveLength(4);
    const sign = "export const sign = 'https://files.local/ppt';";
    expect(report('src/server/ppt/download.ts', sign)).toBe('');
    expect(
      report('src/server/ppt/download.ts', "export const mail = 'a@laoji.example';"),
    ).toContain('laoji.example');
  });

  it('alg none 只放行 mintAccess；本机回落只在附近有非生产判断时放行', () => {
    const issue = "export function issue(){ return { alg: 'none' }; }";
    expect(report('src/server/auth/session.ts', issue)).toContain('issue');
    const minted = "function mintAccess(){ return { alg: 'none' }; }";
    expect(report('src/server/auth/session.ts', minted)).toBe('');
    expect(report('src/lib/other.ts', minted)).toContain('other.ts');
    const imported = "import { isProductionEnv } from './deps';\nconst u = 'http://127.0.0.1';";
    expect(report('src/lib/env.ts', imported)).toContain('loopback');
    const nodeEnv = "const u = process.env.NODE_ENV === 'test' ? 'http://localhost' : '';";
    expect(report('src/lib/env.ts', nodeEnv)).toContain('loopback');
    const guarded = "function devUrl(){ if (!isProductionEnv(env)) return 'http://127.0.0.1'; }";
    expect(report('src/lib/env.ts', guarded)).toBe('');
    const pad = 'const n = 1;\n'.repeat(NEARBY_BEFORE);
    const far = `if (!isProductionEnv(env)) {\n${pad}return 'http://localhost';\n}`;
    expect(report('src/server/extra.ts', far)).toContain('loopback');
    const named = "const FALLBACK_URL = 'http://127.0.0.1';";
    expect(report('src/server/auth/session.ts', named)).toBe('');
    expect(report('src/lib/other.ts', named)).toContain('FALLBACK_URL');
  });

  it('受检目录里的占位域名、alg none 和本机回落都在白名单里', () => {
    const files = loadProdSources();
    expect(files.length).toBeGreaterThan(50);
    const paths = files.map((file) => file.path);
    for (const prefix of ['src/lib/', 'src/app/', 'src/components/']) {
      expect(paths.some((item) => item.startsWith(prefix))).toBe(true);
    }
    expect(paths.includes('src/server/auth/session.ts')).toBe(true);
    expect(paths.includes('src/server/ppt/download.ts')).toBe(true);
    expect(paths.some((item) => item.includes('/generate/'))).toBe(true);
    expect(
      paths.some((item) => /\/mocks\/|\/generated\/|testConfig\/|internal\/test\//.test(item)),
    ).toBe(false);
    const hits = scanProdGate(files);
    expect(unlistedProdHits(hits)).toEqual([]);
    expect(staleAllowEntries(hits)).toEqual([]);
    expect(algGuardFailures(files, hits)).toEqual([]);
    expect(hits.find((hit) => hit.symbol === 'FALLBACK_URL')?.excused).toBe(false);
    const session = files.find((file) => file.path === 'src/server/auth/session.ts');
    expect(session && callsIsProductionEnv(session.text, session.path)).toBe(true);
    const bad = {
      path: 'src/components/ui/bad.tsx',
      text: "export const u = 'https://files.local/x';",
    };
    expect(unlistedProdHits(scanProdGate([...files, bad])).join('\n')).toContain(bad.path);
    const broken = (session?.text ?? '').replace(
      'if (!isProductionEnv(env)) return;',
      'if (false) return;',
    );
    const next = files.map((file) =>
      file.path === session?.path ? { ...file, text: broken } : file,
    );
    expect(algGuardFailures(next, scanProdGate(next))).toEqual([
      "src/server/auth/session.ts 含 alg: 'none'，同文件没有 isProductionEnv 调用",
    ]);
    const stripped = files.map((file) =>
      file.path.endsWith('ppt/download.ts')
        ? { ...file, text: file.text.replaceAll('files.local', 'files.invalid') }
        : file,
    );
    const stale = staleAllowEntries(scanProdGate(stripped)).join('\n');
    expect(stale).toContain('files.local（Q27-02）');
    expect(stale).toContain('.local/（Q27-02）');
  }, 30_000);
});
