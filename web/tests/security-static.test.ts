import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

export type SourceFile = { path: string; text: string };
export type Finding = {
  rule: 'supabase-host' | 'fetch-target' | 'client-imports-server-only';
  file: string;
  line: number;
  detail: string;
};

type K = 'api' | 'suffix' | 'bad' | 'unk';

function lineOf(sf: ts.SourceFile, node: ts.Node): number {
  return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
}

function parse(file: string, text: string): ts.SourceFile {
  const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
}

function isApi(s: string): boolean {
  return /^\/api\/v1(?:$|[/?#])/.test(s) && !s.includes('://') && !s.startsWith('//');
}

function isSuffix(s: string): boolean {
  return !s.includes('://') && !/supabase\.co/i.test(s) && !s.startsWith('//') && /^[/?#]/.test(s);
}

function kindOf(s: string): K {
  return isApi(s) ? 'api' : isSuffix(s) ? 'suffix' : 'bad';
}

function isEnv(e: ts.Expression): boolean {
  return (
    ts.isPropertyAccessExpression(e) &&
    ts.isPropertyAccessExpression(e.expression) &&
    ts.isIdentifier(e.expression.expression) &&
    e.expression.expression.text === 'process' &&
    e.expression.name.text === 'env'
  );
}

function templateKind(e: ts.TemplateExpression): K {
  const parts = [e.head.text, ...e.templateSpans.map((s) => s.literal.text)];
  if (parts.some((p) => p.includes('://') || /supabase\.co/i.test(p) || p.startsWith('//')))
    return 'bad';
  const head = parts[0] ?? '';
  if (isApi(head) || head === '/api/v1' || /^\/api\/v1[/?#]/.test(head)) return 'api';
  if (head.startsWith('/') || head.startsWith('?') || head.startsWith('#')) return 'suffix';
  return 'bad';
}

function ownReturns(body: ts.ConciseBody): ts.Expression[] {
  if (!ts.isBlock(body)) return [body];
  const out: ts.Expression[] = [];
  const visit = (n: ts.Node) => {
    if (n !== body && (ts.isFunctionLike(n) || ts.isClassLike(n))) return;
    if (ts.isReturnStatement(n)) {
      if (n.expression) out.push(n.expression);
      return;
    }
    ts.forEachChild(n, visit);
  };
  visit(body);
  return out;
}

function evalExpr(e: ts.Expression, scope: Map<string, K>, fns: Set<string>): K {
  if (ts.isParenthesizedExpression(e)) return evalExpr(e.expression, scope, fns);
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return kindOf(e.text);
  if (ts.isTemplateExpression(e)) return templateKind(e);
  if (ts.isIdentifier(e)) return scope.get(e.text) ?? 'unk';
  if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = evalExpr(e.left, scope, fns);
    const right = evalExpr(e.right, scope, fns);
    return left === 'api' && right !== 'bad' ? 'api' : 'bad';
  }
  if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
    return isEnv(e.left) &&
      (ts.isStringLiteral(e.right) || ts.isNoSubstitutionTemplateLiteral(e.right)) &&
      e.right.text === '/api/v1'
      ? 'api'
      : 'bad';
  if (ts.isCallExpression(e) && ts.isIdentifier(e.expression) && fns.has(e.expression.text))
    return 'api';
  return 'bad';
}

function envOf(sf: ts.SourceFile): { scope: Map<string, K>; fns: Set<string> } {
  const scope = new Map<string, K>();
  const fns = new Set<string>();
  const funcs: { name: string; body: ts.ConciseBody }[] = [];
  for (const st of sf.statements) {
    if (ts.isVariableStatement(st)) {
      for (const d of st.declarationList.declarations) {
        if (!ts.isIdentifier(d.name) || !d.initializer) continue;
        if (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer)) continue;
        scope.set(d.name.text, evalExpr(d.initializer, scope, fns));
      }
    } else if (ts.isFunctionDeclaration(st) && st.name && st.body) {
      funcs.push({ name: st.name.text, body: st.body });
    }
  }
  for (const fn of funcs) {
    const rets = ownReturns(fn.body);
    if (rets.length > 0 && rets.every((r) => evalExpr(r, scope, fns) === 'api')) fns.add(fn.name);
  }
  return { scope, fns };
}

function isFetchCallee(e: ts.Expression): boolean {
  const expr = ts.isParenthesizedExpression(e) ? e.expression : e;
  if (ts.isIdentifier(expr)) return expr.text === 'fetch';
  if (!ts.isPropertyAccessExpression(expr) || expr.name.text !== 'fetch') return false;
  return (
    ts.isIdentifier(expr.expression) &&
    ['window', 'globalThis', 'global'].includes(expr.expression.text)
  );
}

function fetchHits(file: string, sf: ts.SourceFile): Finding[] {
  const { scope, fns } = envOf(sf);
  const out: Finding[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n) && isFetchCallee(n.expression)) {
      const arg = n.arguments[0];
      const ok = arg !== undefined && evalExpr(arg, scope, fns) === 'api';
      if (!ok) {
        const text = arg ? arg.getText(sf).replace(/\s+/g, ' ').slice(0, 80) : '(none)';
        out.push({
          rule: 'fetch-target',
          file,
          line: lineOf(sf, n.expression),
          detail: `fetch() target is not relative /api/v1 (${text})`,
        });
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

function importsOf(sf: ts.SourceFile): { spec: string; line: number }[] {
  const out: { spec: string; line: number }[] = [];
  const visit = (n: ts.Node) => {
    if ((ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier) {
      if (ts.isStringLiteral(n.moduleSpecifier))
        out.push({ spec: n.moduleSpecifier.text, line: lineOf(sf, n.moduleSpecifier) });
    } else if (
      ts.isCallExpression(n) &&
      n.expression.kind === ts.SyntaxKind.ImportKeyword &&
      n.arguments[0] &&
      ts.isStringLiteral(n.arguments[0])
    ) {
      out.push({ spec: n.arguments[0].text, line: lineOf(sf, n.arguments[0]) });
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

function hasUseClient(sf: ts.SourceFile): boolean {
  const first = sf.statements[0];
  return (
    !!first &&
    ts.isExpressionStatement(first) &&
    ts.isStringLiteral(first.expression) &&
    first.expression.text === 'use client'
  );
}

function supabaseHits(file: string, text: string): Finding[] {
  const re = /(?:^|[^A-Za-z0-9-])((?:[A-Za-z0-9-]+\.)+supabase\.co)(?![A-Za-z0-9-])/gi;
  const out: Finding[] = [];
  for (const m of text.matchAll(re)) {
    if (!m[1] || m.index === undefined) continue;
    const at = m.index + m[0].indexOf(m[1]);
    const line = text.slice(0, at).split('\n').length;
    out.push({ rule: 'supabase-host', file, line, detail: `literal *.supabase.co (${m[1]})` });
  }
  return out;
}

function candidates(base: string): string[] {
  const exts = ['.ts', '.tsx', '.mts', '.d.ts', '.json'];
  if (/\.(tsx?|mts|jsx|json)$/.test(base)) return [base];
  const js = /^(.*)\.(?:js|mjs|cjs)$/.exec(base);
  if (js?.[1]) return [base, ...exts.map((ext) => js[1] + ext)];
  return [...exts.map((ext) => base + ext), `${base}/index.ts`, `${base}/index.tsx`];
}

function resolveSpec(fromFile: string, spec: string, files: Map<string, string>): string | null {
  const base = spec.startsWith('@/')
    ? `src/${spec.slice(2)}`
    : spec.startsWith('./') || spec.startsWith('../')
      ? path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), spec))
      : '';
  if (!base) return null;
  return candidates(base).find((c) => files.has(c)) ?? null;
}

function serverOnlyHits(
  files: Map<string, string>,
  subjects: Set<string>,
  parsed: Map<string, ts.SourceFile>,
): Finding[] {
  const tree = (file: string) => {
    const hit = parsed.get(file);
    if (hit) return hit;
    const text = files.get(file);
    if (text === undefined || !/\.(tsx?|mts)$/.test(file)) return undefined;
    const sf = parse(file, text);
    parsed.set(file, sf);
    return sf;
  };
  const out: Finding[] = [];
  for (const file of subjects) {
    const sf = tree(file);
    if (!sf || !hasUseClient(sf)) continue;
    for (const imp of importsOf(sf)) {
      const resolved = imp.spec === 'server-only' ? '' : resolveSpec(file, imp.spec, files);
      const target = resolved ? tree(resolved) : undefined;
      const importsOnly = target ? importsOf(target).some((s) => s.spec === 'server-only') : false;
      const unresolved =
        imp.spec !== 'server-only' &&
        resolved === null &&
        (imp.spec.startsWith('.') || imp.spec.startsWith('@/'));
      if (imp.spec !== 'server-only' && !importsOnly && !unresolved) continue;
      const detail =
        imp.spec === 'server-only'
          ? 'imports server-only'
          : unresolved
            ? `unresolved import ${imp.spec}`
            : `imports ${imp.spec} which imports server-only`;
      out.push({ rule: 'client-imports-server-only', file, line: imp.line, detail });
    }
  }
  return out;
}

export function scanSources(files: readonly SourceFile[], scope?: readonly string[]): Finding[] {
  const map = new Map(files.map((f) => [f.path.replaceAll('\\', '/'), f.text]));
  const subjects = (scope ?? [...map.keys()]).map((p) => p.replaceAll('\\', '/'));
  const parsed = new Map<string, ts.SourceFile>();
  const findings: Finding[] = [];
  for (const file of subjects) {
    const text = map.get(file);
    if (text === undefined) continue;
    findings.push(...supabaseHits(file, text));
    if (!/\.(tsx?|mts)$/.test(file)) continue;
    const sf = parse(file, text);
    parsed.set(file, sf);
    findings.push(...fetchHits(file, sf));
  }
  findings.push(...serverOnlyHits(map, new Set(subjects), parsed));
  findings.sort(
    (a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.rule.localeCompare(b.rule),
  );
  return findings;
}

export function formatFindings(findings: readonly Finding[]): string[] {
  return findings.map((f) => `${f.file}:${f.line} ${f.detail}`);
}

function loadTree(): { files: SourceFile[]; scope: string[] } {
  const src = path.resolve(__dirname, '../src');
  const files: SourceFile[] = [];
  const walk = (dir: string, rel: string) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const child = `${rel}/${ent.name}`;
      if (ent.isDirectory()) {
        if (child !== 'src/app/api') walk(path.join(dir, ent.name), child);
      } else if (/\.(tsx?|mts|json)$/.test(ent.name)) {
        files.push({ path: child, text: fs.readFileSync(path.join(dir, ent.name), 'utf8') });
      }
    }
  };
  walk(src, 'src');
  const scope = files
    .map((f) => f.path)
    .filter((p) => /^src\/(components|lib)\//.test(p) || /^src\/app\/(?!api\/)/.test(p));
  return { files, scope };
}

const byRule = (files: readonly SourceFile[], rule: Finding['rule']) =>
  formatFindings(scanSources(files).filter((h) => h.rule === rule));

describe('security-static', () => {
  it('AC-PURE: exported scanner judges inline strings only', () => {
    expect(typeof scanSources).toBe('function');
    const hits = scanSources([
      { path: 'inline.ts', text: "fetch('https://proj.supabase.co/auth/v1')\n" },
    ]);
    expect(hits.map((h) => `${h.file}:${h.line} ${h.rule}`).sort()).toEqual([
      'inline.ts:1 fetch-target',
      'inline.ts:1 supabase-host',
    ]);
  });

  it('AC-SUPABASE: fixture literal *.supabase.co is a violation', () => {
    expect(
      byRule(
        [
          {
            path: 'src/lib/a.ts',
            text: "const u = 'https://proj.supabase.co/rest';\nimport x from '@supabase/ssr';\nconst n = 'notsupabase.co';\n",
          },
        ],
        'supabase-host',
      ),
    ).toEqual(['src/lib/a.ts:1 literal *.supabase.co (proj.supabase.co)']);
  });

  it('AC-FETCH: fixture fetch off /api/v1 is a violation', () => {
    const cases = [
      ["fetch('https://example.com/x')\n", 'a.ts:1'],
      ["fetch('/health')\n", 'a.ts:1'],
      ["fetch('//cdn.example.com/a')\n", 'a.ts:1'],
      ["fetch('https://proj.supabase.co/rest')\n", 'a.ts:1'],
      [
        "const API_BASE = process.env.NEXT_PUBLIC_API_BASE ?? 'https://abc.supabase.co';\nfetch(API_BASE + '/auth/v1')\n",
        'a.ts:2',
      ],
      [
        "const evil = 'https://abc.supabase.co';\nconst API_BASE = process.env.NEXT_PUBLIC_API_BASE ?? '/api/v1';\nfetch(API_BASE + evil)\n",
        'a.ts:3',
      ],
    ] as const;
    for (const [text, at] of cases) {
      expect(
        byRule([{ path: 'a.ts', text }], 'fetch-target').some((h) => h.startsWith(at)),
        text,
      ).toBe(true);
    }
  });

  it('AC-FETCH: fixture relative /api/v1 targets are allowed', () => {
    const cases = [
      "fetch('/api/v1/me')\n",
      'fetch("/api/v1")\n',
      "const API_BASE = process.env.NEXT_PUBLIC_API_BASE ?? '/api/v1';\nfetch(API_BASE + '/auth/refresh')\n",
      "const API_BASE = process.env.NEXT_PUBLIC_API_BASE ?? '/api/v1';\nexport function buildUrl(path: string) {\n  const url = path;\n  return API_BASE + url;\n}\nfetch(buildUrl('/me'))\n",
      'fetch(`/api/v1/spaces/${id}`)\n',
    ];
    for (const text of cases)
      expect(byRule([{ path: 'a.ts', text }], 'fetch-target'), text).toEqual([]);
  });

  it('AC-SERVER-ONLY: fixture direct import of a server-only module is a violation', () => {
    const hits = byRule(
      [
        {
          path: 'src/app/bad.tsx',
          text: "'use client';\nimport { a } from '@/server/auth/session';\n",
        },
        {
          path: 'src/server/auth/session.ts',
          text: "import 'server-only';\nexport const a = 1;\n",
        },
        { path: 'src/app/ok.tsx', text: "'use client';\nimport { b } from './mid';\n" },
        {
          path: 'src/app/mid.ts',
          text: "import { a } from '@/server/auth/session';\nexport const b = 1;\n",
        },
        { path: 'src/app/pkg.tsx', text: "'use client';\nimport 'server-only';\n" },
      ],
      'client-imports-server-only',
    );
    expect(hits.some((h) => h.startsWith('src/app/bad.tsx:2'))).toBe(true);
    expect(hits.some((h) => h.startsWith('src/app/pkg.tsx:2'))).toBe(true);
    expect(hits.some((h) => h.startsWith('src/app/ok.tsx'))).toBe(false);
  });

  const tree = loadTree();
  const treeHits = scanSources(tree.files, tree.scope);

  it('AC-G-6 AC-SUPABASE: no *.supabase.co literal in client source', () => {
    expect(formatFindings(treeHits.filter((h) => h.rule === 'supabase-host'))).toEqual([]);
  });

  it('AC-G-6 AC-FETCH: client fetch() calls only target relative /api/v1', () => {
    expect(formatFindings(treeHits.filter((h) => h.rule === 'fetch-target'))).toEqual([]);
  });

  it('AC-G-6 AC-SERVER-ONLY: use client files do not directly import a server-only module', () => {
    expect(formatFindings(treeHits.filter((h) => h.rule === 'client-imports-server-only'))).toEqual(
      [],
    );
  });
});
