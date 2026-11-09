/**
 * 调用 getDeps 的 route.ts 必须加载 @/server/kb/deps。
 * 否则工厂为空，getDeps 抛 INTERNAL_ERROR（web/src/server/kb/context.ts）。
 * 与 web/src/app/api/v1/files/route.ts 第 1 行相同。import type 不执行模块。
 */
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const API = path.resolve(__dirname, '../../src/app/api');
const DEPS = '@/server/kb/deps';

function walkRoutes(dir: string): string[] {
  const found: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) found.push(...walkRoutes(full));
    else if (entry.isFile() && entry.name === 'route.ts') found.push(full);
  }
  return found;
}

function moduleSpecifier(node: ts.Node): string | null {
  if (!ts.isImportDeclaration(node) && !ts.isExportDeclaration(node)) return null;
  const spec = node.moduleSpecifier;
  return spec && ts.isStringLiteral(spec) ? spec.text : null;
}

/** 副作用导入和值导入会 registerDepsFactory。纯类型导入会被抹掉。 */
function importLoads(node: ts.ImportDeclaration): boolean {
  const clause = node.importClause;
  if (!clause) return true;
  if (clause.isTypeOnly) return false;
  const named = clause.namedBindings;
  if (named && ts.isNamedImports(named)) return named.elements.some((el) => !el.isTypeOnly);
  return true;
}

function loadsDeps(text: string): boolean {
  const sf = ts.createSourceFile('route.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  let hit = false;
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && moduleSpecifier(node) === DEPS && importLoads(node)) {
      hit = true;
    }
    if (ts.isExportDeclaration(node) && !node.isTypeOnly && moduleSpecifier(node) === DEPS) {
      hit = true;
    }
    const dynamic =
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments[0] &&
      ts.isStringLiteral(node.arguments[0]) &&
      node.arguments[0].text === DEPS;
    if (dynamic) hit = true;
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return hit;
}

function callsGetDeps(text: string): boolean {
  const sf = ts.createSourceFile('route.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  let hit = false;
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'getDeps'
    ) {
      hit = true;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return hit;
}

/** 返回缺导入的相对路径；不调用 getDeps 或已加载模块时返回 null。 */
function routeMissingDepsImport(rel: string, text: string): string | null {
  if (!callsGetDeps(text)) return null;
  return loadsDeps(text) ? null : rel;
}

describe('route kb deps import', () => {
  it('缺导入的样例失败，有导入或未调用的样例通过', () => {
    const call = 'export const DELETE = (req: Request) => getDeps(req);';
    expect(routeMissingDepsImport('a/route.ts', call)).toBe('a/route.ts');
    expect(routeMissingDepsImport('b/route.ts', `import '${DEPS}';\n${call}`)).toBeNull();
    expect(
      routeMissingDepsImport(
        'c/route.ts',
        `import { registerSupabaseDeps } from '${DEPS}';\n${call}`,
      ),
    ).toBeNull();
    expect(routeMissingDepsImport('d/route.ts', `import('${DEPS}');\n${call}`)).toBeNull();
    expect(routeMissingDepsImport('e/route.ts', `import type { X } from '${DEPS}';\n${call}`)).toBe(
      'e/route.ts',
    );
    expect(
      routeMissingDepsImport(
        'h/route.ts',
        `import { a } from '@/server/other';\nimport type { X } from '${DEPS}';\n${call}`,
      ),
    ).toBe('h/route.ts');
    expect(routeMissingDepsImport('i/route.ts', `import { type X } from '${DEPS}';\n${call}`)).toBe(
      'i/route.ts',
    );
    expect(
      routeMissingDepsImport(
        'g/route.ts',
        `export { registerSupabaseDeps } from '${DEPS}';\n${call}`,
      ),
    ).toBeNull();
    expect(
      routeMissingDepsImport('f/route.ts', '// getDeps(req)\nexport const GET = () => 1;'),
    ).toBeNull();
  });

  it('api 路由调用 getDeps 时导入 kb deps', () => {
    const missing = walkRoutes(API)
      .map((file) => {
        const rel = path.relative(API, file).replaceAll('\\', '/');
        return routeMissingDepsImport(rel, fs.readFileSync(file, 'utf8'));
      })
      .filter((rel): rel is string => rel !== null)
      .sort();
    expect(missing).toEqual([]);
  });
});
