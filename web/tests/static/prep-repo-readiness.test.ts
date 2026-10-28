/**
 * Q30-05：PREP_REPO 改默认值之前，岗位卡六组都要按这个变量选用 getPrepDeps 的 repo。
 * 代码默认仍是 memory（未设置、空串、memory 以及除此之外的值都不进 supabase）。本文件不改默认值。
 * 某一组的开关合进 origin/main 之后，它的 it.fails 会变红，提醒改成 it。
 * 六组都是 it 之后，Q26-05 的 runbook 才可以改默认值。
 *
 * origin/main b8951feb：questions（#506）、CRUD（Q27-06）、checklist（Q27-07）、
 * breakdown chain 与 match（Q27-08）已合入，用 it。retry（Q27-09）未合入，用 it.fails。
 */
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

export type SourceText = { path: string; text: string };

export type PrepRouteGroup = {
  id: string;
  title: string;
  task: string;
  /** 该组开关已在 origin/main 合入。未合入的组必须保持 false，这样 it.fails 才会在合入时变红。 */
  ready: boolean;
  files: readonly string[];
};

export const PREP_ROUTE_GROUPS: readonly PrepRouteGroup[] = [
  {
    id: 'crud',
    title: 'CRUD',
    task: 'Q27-06',
    ready: true,
    files: [
      'src/app/api/v1/job-cards/route.ts',
      'src/app/api/v1/job-cards/[jobCardId]/route.ts',
      'src/server/prep/cards.ts',
    ],
  },
  {
    id: 'checklist',
    title: 'checklist',
    task: 'Q27-07',
    ready: true,
    files: [
      'src/app/api/v1/job-cards/[jobCardId]/checklist/route.ts',
      'src/server/prep/checklist.ts',
    ],
  },
  {
    id: 'breakdown',
    title: 'breakdown chain',
    task: 'Q27-08',
    ready: true,
    files: [
      'src/app/api/v1/job-cards/[jobCardId]/breakdown/route.ts',
      'src/server/prep/breakdown.ts',
      'src/server/prep/pipeline.ts',
    ],
  },
  {
    id: 'match',
    title: 'match',
    task: 'Q27-08',
    ready: true,
    files: [
      'src/app/api/v1/job-cards/[jobCardId]/match/route.ts',
      'src/server/prep/match-service.ts',
    ],
  },
  {
    id: 'retry',
    title: 'retry',
    task: 'Q27-09',
    ready: false,
    files: ['src/app/api/v1/job-cards/[jobCardId]/retry/route.ts', 'src/server/prep/retry.ts'],
  },
  {
    id: 'questions',
    title: 'questions',
    task: '#506',
    ready: true,
    files: [
      'src/app/api/v1/job-cards/[jobCardId]/questions/route.ts',
      'src/app/api/v1/job-cards/[jobCardId]/questions/[questionId]/route.ts',
      'src/server/prep/questions-service.ts',
    ],
  },
];

const WEB = path.resolve(__dirname, '../..');
const PREP_REPO_READ = /process\.env\.PREP_REPO\b/;
const PREP_DEPS_CALL = /getPrepDeps\s*\([^)]*\)/;

export type ImportedCall = { local: string; exported: string; spec: string };

export type SwitchEvidence = { readsPrepRepo: boolean; usesGetPrepDepsRepo: boolean };

/** 丢掉注释，保留空白，避免注释里的 getPrepDeps(req).repo 被当成已经接线。 */
export function stripComments(text: string): string {
  const scanner = ts.createScanner(
    ts.ScriptTarget.Latest,
    false,
    ts.LanguageVariant.Standard,
    text,
  );
  let out = '';
  while (true) {
    const kind = scanner.scan();
    if (kind === ts.SyntaxKind.EndOfFileToken) break;
    if (
      kind === ts.SyntaxKind.SingleLineCommentTrivia ||
      kind === ts.SyntaxKind.MultiLineCommentTrivia
    ) {
      continue;
    }
    out += scanner.getTokenText();
  }
  return out;
}

export function usesGetPrepDepsRepo(text: string): boolean {
  const code = stripComments(text);
  if (new RegExp(`${PREP_DEPS_CALL.source}\\s*\\.repo\\b`).test(code)) return true;
  const binding = new RegExp(
    `(?:const|let)\\s+([A-Za-z_$][\\w$]*)\\s*=\\s*${PREP_DEPS_CALL.source}`,
  ).exec(code);
  if (!binding) return false;
  return new RegExp(`\\b${binding[1]}\\.repo\\b`).test(code);
}

export function importedCalls(text: string): ImportedCall[] {
  const sf = ts.createSourceFile('route.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const specs = new Map<string, { exported: string; spec: string }>();
  const calls: ImportedCall[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isImportDeclaration(node) &&
      node.importClause &&
      !node.importClause.isTypeOnly &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      node.importClause.namedBindings &&
      ts.isNamedImports(node.importClause.namedBindings)
    ) {
      const spec = node.moduleSpecifier.text;
      for (const el of node.importClause.namedBindings.elements) {
        if (el.isTypeOnly) continue;
        specs.set(el.name.text, { exported: el.propertyName?.text ?? el.name.text, spec });
      }
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const info = specs.get(node.expression.text);
      if (info)
        calls.push({ local: node.expression.text, exported: info.exported, spec: info.spec });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return calls;
}

/** 只取顶层函数体。同文件里别的函数读了开关，不算这条调用已经接线。 */
export function functionSource(text: string, name: string): string | null {
  const sf = ts.createSourceFile('mod.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  for (const stmt of sf.statements) {
    if (ts.isFunctionDeclaration(stmt) && stmt.name?.text === name) return stmt.getText(sf);
    if (!ts.isVariableStatement(stmt)) continue;
    for (const decl of stmt.declarationList.declarations) {
      if (!ts.isIdentifier(decl.name) || decl.name.text !== name || !decl.initializer) continue;
      return decl.initializer.getText(sf);
    }
  }
  return null;
}

export function resolvePrepModule(fromPath: string, spec: string): string | null {
  const from = fromPath.replaceAll('\\', '/');
  let rel: string;
  if (spec.startsWith('@/')) rel = `src/${spec.slice(2)}`;
  else if (spec.startsWith('.'))
    rel = path.posix.normalize(path.posix.join(path.posix.dirname(from), spec));
  else return null;
  if (!rel.endsWith('.ts')) rel += '.ts';
  if (!rel.startsWith('src/server/prep/')) return null;
  return rel;
}

/**
 * 组内 route.ts 或服务层要同时读到 PREP_REPO，并使用 getPrepDeps 的 repo。
 * 路由若只调用 analysisRepoFor 这类函数，则看该函数自己的函数体，不看它所在文件的其他函数。
 */
export function assessPrepSwitch(
  files: readonly SourceText[],
  load: (fromPath: string, spec: string) => SourceText | null,
): SwitchEvidence {
  let readsPrepRepo = false;
  let usesRepo = false;
  const seen = new Set<string>();
  const consider = (label: string, text: string) => {
    if (seen.has(label)) return;
    seen.add(label);
    if (PREP_REPO_READ.test(stripComments(text))) readsPrepRepo = true;
    if (usesGetPrepDepsRepo(text)) usesRepo = true;
  };
  for (const file of files) consider(file.path, file.text);
  for (const file of files) {
    for (const call of importedCalls(file.text)) {
      const mod = load(file.path, call.spec);
      if (!mod) continue;
      const body = functionSource(mod.text, call.exported);
      if (body) consider(`${mod.path}#${call.exported}`, body);
    }
  }
  return { readsPrepRepo, usesGetPrepDepsRepo: usesRepo };
}

export function prepSwitchReady(evidence: SwitchEvidence): boolean {
  return evidence.readsPrepRepo && evidence.usesGetPrepDepsRepo;
}

/** 未设置必须仍走 memory。不允许把 PREP_REPO 默认写成 supabase，也不允许赋值。 */
export function prepRepoDefaultViolations(text: string): string[] {
  const src = stripComments(text);
  const violations: string[] = [];
  const re = /process\.env\.PREP_REPO\b/g;
  for (const match of src.matchAll(re)) {
    const after = src.slice(match.index + match[0].length);
    if (/^\s*(?:===|!==)\s*['"]supabase['"]/.test(after)) continue;
    violations.push(after.slice(0, 24).replace(/\s+/g, ' '));
  }
  if (/PREP_REPO\s*(?:\?\?|\|\|)\s*['"]supabase['"]/.test(src)) violations.push('default supabase');
  if (/PREP_REPO\s*=\s*['"]supabase['"]/.test(src)) violations.push('assign supabase');
  return violations;
}

function abs(rel: string): string {
  return path.join(WEB, ...rel.split('/'));
}

function readRel(rel: string): SourceText {
  return { path: rel, text: fs.readFileSync(abs(rel), 'utf8') };
}

function loadModule(fromPath: string, spec: string): SourceText | null {
  const rel = resolvePrepModule(fromPath, spec);
  if (!rel || !fs.existsSync(abs(rel))) return null;
  return readRel(rel);
}

function assessGroup(group: PrepRouteGroup): SwitchEvidence {
  return assessPrepSwitch(
    group.files.map((file) => readRel(file)),
    loadModule,
  );
}

function walkSrc(dir: string, out: string[]): void {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const child = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (ent.name === 'node_modules' || ent.name === '.next') continue;
      walkSrc(child, out);
      continue;
    }
    if (ent.isFile() && /\.(?:[cm]?tsx?|jsx?|mjs|cjs)$/.test(ent.name)) out.push(child);
  }
}

describe('Q30-05 PREP_REPO 就绪', () => {
  it('六组源文件都在', () => {
    for (const group of PREP_ROUTE_GROUPS) {
      expect(group.files.length).toBeGreaterThan(0);
      for (const file of group.files) expect(fs.existsSync(abs(file)), file).toBe(true);
    }
  });

  it('注释里的开关不算接线', () => {
    const text =
      '/** getPrepDeps(req).repo process.env.PREP_REPO */\nexport const db = prepCardDb();\n';
    expect(
      prepSwitchReady(assessPrepSwitch([{ path: 'src/server/prep/retry.ts', text }], () => null)),
    ).toBe(false);
  });

  it('同一文件读 PREP_REPO 并取 getPrepDeps 的 repo 算接线', () => {
    const text = `export function authed(req: Request) {
      return process.env.PREP_REPO === 'supabase' ? getPrepDeps(req).repo : null;
    }`;
    expect(prepSwitchReady(assessPrepSwitch([{ path: 'a.ts', text }], () => null))).toBe(true);
  });

  it('拆成 deps.repo 也算使用 getPrepDeps 的 repo', () => {
    const text = `export function authed(req: Request) {
      if (process.env.PREP_REPO !== 'supabase') return null;
      const deps = getPrepDeps(req);
      return deps.repo;
    }`;
    expect(usesGetPrepDepsRepo(text)).toBe(true);
    expect(prepSwitchReady(assessPrepSwitch([{ path: 'a.ts', text }], () => null))).toBe(true);
  });

  it('路由调用的函数体同时读开关并返回 repo 算接线', () => {
    const route = `import { analysisRepoFor } from '@/server/prep/breakdown';
      export const POST = (req: Request) => analysisRepoFor(req);`;
    const service = `export function matchCards(routeRepo?: object) {
      if (process.env.PREP_REPO === 'supabase') return routeRepo;
    }`;
    const helper = `export function analysisRepoFor(req: Request) {
      if (process.env.PREP_REPO !== 'supabase') return undefined;
      return getPrepDeps(req).repo;
    }
    export function assertCircuitClosed() { return 1; }`;
    const files = [
      { path: 'src/app/api/v1/job-cards/[jobCardId]/match/route.ts', text: route },
      { path: 'src/server/prep/match-service.ts', text: service },
    ];
    const load = (_from: string, spec: string) =>
      spec.endsWith('/breakdown') ? { path: 'src/server/prep/breakdown.ts', text: helper } : null;
    expect(prepSwitchReady(assessPrepSwitch(files, load))).toBe(true);
  });

  it('同文件其他函数有开关、实际调用的函数没有，不算接线', () => {
    const route = `import { retryJobCard } from '@/server/prep/retry';
      export const POST = (req: Request) => retryJobCard(req);`;
    const retry = `import { assertCircuitClosed } from '@/server/prep/breakdown';
      export function retryJobCard() { assertCircuitClosed(); return prepCardDb(); }`;
    const breakdown = `export function analysisRepoFor(req: Request) {
      if (process.env.PREP_REPO === 'supabase') return getPrepDeps(req).repo;
    }
    export function assertCircuitClosed() { return 1; }`;
    const files = [
      { path: 'src/app/api/v1/job-cards/[jobCardId]/retry/route.ts', text: route },
      { path: 'src/server/prep/retry.ts', text: retry },
    ];
    const load = (_from: string, spec: string) =>
      spec.endsWith('/breakdown')
        ? { path: 'src/server/prep/breakdown.ts', text: breakdown }
        : null;
    expect(prepSwitchReady(assessPrepSwitch(files, load))).toBe(false);
  });

  it('补上 PREP_REPO 与 getPrepDeps 的 repo 之后变成已接线', () => {
    const retry = `export function retryJobCard(req: Request) {
      if (process.env.PREP_REPO === 'supabase') return getPrepDeps(req).repo;
      return prepCardDb();
    }`;
    expect(
      prepSwitchReady(
        assessPrepSwitch([{ path: 'src/server/prep/retry.ts', text: retry }], () => null),
      ),
    ).toBe(true);
  });

  it('src 里 PREP_REPO 只和 supabase 做严格比较，默认仍是 memory', () => {
    expect(prepRepoDefaultViolations(`process.env.PREP_REPO === 'supabase'`)).toEqual([]);
    expect(prepRepoDefaultViolations(`process.env.PREP_REPO !== 'supabase'`)).toEqual([]);
    expect(prepRepoDefaultViolations(`process.env.PREP_REPO ?? 'supabase'`)).toEqual([
      " ?? 'supabase'",
      'default supabase',
    ]);
    expect(prepRepoDefaultViolations(`process.env.PREP_REPO = 'supabase'`)).toEqual([
      " = 'supabase'",
      'assign supabase',
    ]);
    const files: string[] = [];
    walkSrc(path.join(WEB, 'src'), files);
    expect(files.length).toBeGreaterThan(10);
    const hits: string[] = [];
    for (const file of files) {
      const text = fs.readFileSync(file, 'utf8');
      if (!text.includes('PREP_REPO')) continue;
      const violations = prepRepoDefaultViolations(text);
      if (violations.length > 0) hits.push(`${path.relative(WEB, file)} ${violations.join(',')}`);
    }
    expect(hits).toEqual([]);
  });

  for (const group of PREP_ROUTE_GROUPS) {
    const title = `${group.title} 的 route.ts 或服务层读取 PREP_REPO 并使用 getPrepDeps 的 repo`;
    if (group.ready) {
      it(`${title}（${group.task} 已合入）`, () => {
        expect(prepSwitchReady(assessGroup(group))).toBe(true);
      });
    } else {
      // Q27-09：retry 的 route.ts 与 retry.ts 仍只走 prepCardDb()。开关合入后这条 it.fails 变红，再改成 it。
      it.fails(`${title}（Q27-09）`, () => {
        expect(prepSwitchReady(assessGroup(group))).toBe(true);
      });
    }
  }
});
