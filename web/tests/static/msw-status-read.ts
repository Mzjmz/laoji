/**
 * 从 MSW 源码里读出一个函数会返回的 HTTP 状态。
 * 和 openapi 对照的函数在 msw-response-status.ts，不与 T52-02 的错误码脚本共用。
 */
import ts from 'typescript';

export type SourceText = { path: string; text: string };

export type Hit = { status: number | 'route'; file: string; line: number };

type FnRef = { file: string; node: ts.FunctionLikeDeclaration };

export type MockLookup = (file: string, name: string) => FnRef | undefined;

const RESPONSE_METHODS = new Set(['json', 'text', 'xml', 'html', 'arrayBuffer', 'formData']);

function isFn(node: ts.Node): node is ts.FunctionLikeDeclaration {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node)
  );
}

function unwrap(expr: ts.Expression): ts.Expression {
  let current = expr;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isTypeAssertionExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isAwaitExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

export function lineOf(node: ts.Node): number {
  const source = node.getSourceFile();
  return source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
}

function propName(name: ts.PropertyName): string {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name))
    return name.text;
  return name.getText();
}

/** 没有 status 键时 MSW 默认 200。动态状态不猜。`r.status` 留给通用桩。 */
function optionsStatus(expr: ts.Expression | undefined): number | 'route' | 'unknown' | null {
  if (!expr) return null;
  const value = unwrap(expr);
  if (!ts.isObjectLiteralExpression(value)) return null;
  for (const prop of value.properties) {
    if (!ts.isPropertyAssignment(prop) || propName(prop.name) !== 'status') continue;
    const init = unwrap(prop.initializer);
    if (ts.isNumericLiteral(init)) return Number(init.text);
    if (init.getText().replace(/\s+/g, '') === 'r.status') return 'route';
    return 'unknown';
  }
  return null;
}

function resolveRelative(fromFile: string, spec: string): string {
  const dir = fromFile.split('/').slice(0, -1);
  const out: string[] = [];
  for (const part of `${dir.join('/')}/${spec}`.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  const joined = out.join('/');
  return joined.endsWith('.ts') ? joined : `${joined}.ts`;
}

function collectFunctions(source: ts.SourceFile, file: string): Map<string, FnRef> {
  const found = new Map<string, FnRef>();
  const visit = (node: ts.Node) => {
    if (ts.isFunctionDeclaration(node) && node.name) found.set(node.name.text, { file, node });
    else if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      isFn(node.initializer)
    ) {
      found.set(node.name.text, { file, node: node.initializer });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

function collectImports(
  source: ts.SourceFile,
  file: string,
): Map<string, { file: string; name: string }> {
  const found = new Map<string, { file: string; name: string }>();
  for (const stmt of source.statements) {
    if (!ts.isImportDeclaration(stmt) || stmt.importClause?.isTypeOnly) continue;
    if (!ts.isStringLiteral(stmt.moduleSpecifier) || !stmt.moduleSpecifier.text.startsWith('.'))
      continue;
    const bindings = stmt.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    const target = resolveRelative(file, stmt.moduleSpecifier.text);
    for (const element of bindings.elements) {
      if (element.isTypeOnly) continue;
      found.set(element.name.text, {
        file: target,
        name: element.propertyName?.text ?? element.name.text,
      });
    }
  }
  return found;
}

function visitReturns(fn: ts.FunctionLikeDeclaration, onReturn: (expr: ts.Expression) => void) {
  const body = fn.body;
  if (!body) return;
  if (!ts.isBlock(body)) {
    onReturn(body);
    return;
  }
  const walk = (node: ts.Node) => {
    if (node !== body && isFn(node)) return;
    if (ts.isReturnStatement(node) && node.expression) onReturn(node.expression);
    ts.forEachChild(node, walk);
  };
  walk(body);
}

function namesBoundTo(fn: ts.FunctionLikeDeclaration, name: string): ts.Expression[] {
  const body = fn.body;
  if (!body || !ts.isBlock(body)) return [];
  const found: ts.Expression[] = [];
  const walk = (node: ts.Node) => {
    if (node !== body && isFn(node)) return;
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === name &&
      node.initializer
    ) {
      found.push(node.initializer);
    }
    ts.forEachChild(node, walk);
  };
  walk(body);
  return found;
}

function pushCode(
  kind: number | 'route' | 'unknown' | null,
  node: ts.Node,
  file: string,
  out: Hit[],
) {
  if (kind === 'unknown') return;
  out.push({ status: kind ?? 200, file, line: lineOf(node) });
}

function knownResponse(expr: ts.Expression, file: string, out: Hit[]): boolean {
  if (ts.isCallExpression(expr)) {
    const callee = expr.expression;
    if (ts.isIdentifier(callee) && callee.text === 'err') {
      const arg = expr.arguments[0] ? unwrap(expr.arguments[0]) : undefined;
      if (arg && ts.isNumericLiteral(arg))
        out.push({ status: Number(arg.text), file, line: lineOf(expr) });
      return true;
    }
    if (
      ts.isPropertyAccessExpression(callee) &&
      callee.expression.getText() === 'HttpResponse' &&
      RESPONSE_METHODS.has(callee.name.text)
    ) {
      pushCode(optionsStatus(expr.arguments[1]), expr, file, out);
      return true;
    }
  }
  if (
    ts.isNewExpression(expr) &&
    expr.expression &&
    ts.isIdentifier(expr.expression) &&
    expr.expression.text === 'HttpResponse'
  ) {
    pushCode(optionsStatus(expr.arguments?.[1]), expr, file, out);
    return true;
  }
  return false;
}

function statusesOf(
  fn: ts.FunctionLikeDeclaration,
  file: string,
  lookup: MockLookup,
  seen: Set<ts.Node>,
): Hit[] {
  if (seen.has(fn)) return [];
  seen.add(fn);
  const out: Hit[] = [];
  const consider = (expr: ts.Expression, owner: ts.FunctionLikeDeclaration, ownerFile: string) => {
    const value = unwrap(expr);
    if (ts.isConditionalExpression(value)) {
      consider(value.whenTrue, owner, ownerFile);
      consider(value.whenFalse, owner, ownerFile);
      return;
    }
    if (ts.isBinaryExpression(value)) {
      const kind = value.operatorToken.kind;
      if (
        kind === ts.SyntaxKind.BarBarToken ||
        kind === ts.SyntaxKind.QuestionQuestionToken ||
        kind === ts.SyntaxKind.AmpersandAmpersandToken
      ) {
        consider(value.left, owner, ownerFile);
        consider(value.right, owner, ownerFile);
        return;
      }
    }
    if (knownResponse(value, ownerFile, out)) return;
    if (ts.isCallExpression(value) && ts.isIdentifier(value.expression)) {
      const target = lookup(ownerFile, value.expression.text);
      if (target) out.push(...statusesOf(target.node, target.file, lookup, seen));
      return;
    }
    if (ts.isIdentifier(value)) {
      for (const init of namesBoundTo(owner, value.text)) consider(init, owner, ownerFile);
    }
  };
  visitReturns(fn, (expr) => consider(expr, fn, file));
  return out;
}

export function indexMockSources(files: SourceText[]): {
  parsed: Map<string, ts.SourceFile>;
  lookup: MockLookup;
} {
  const parsed = new Map<string, ts.SourceFile>();
  const functions = new Map<string, FnRef>();
  const imports = new Map<string, Map<string, { file: string; name: string }>>();
  for (const file of files) {
    const source = ts.createSourceFile(
      file.path,
      file.text,
      ts.ScriptTarget.ES2022,
      true,
      ts.ScriptKind.TS,
    );
    parsed.set(file.path, source);
    for (const [name, ref] of collectFunctions(source, file.path))
      functions.set(`${file.path}#${name}`, ref);
    imports.set(file.path, collectImports(source, file.path));
  }
  const lookup: MockLookup = (file, name) => {
    const imported = imports.get(file)?.get(name);
    return functions.get(imported ? `${imported.file}#${imported.name}` : `${file}#${name}`);
  };
  return { parsed, lookup };
}

export function readReturnStatuses(
  fn: ts.FunctionLikeDeclaration,
  file: string,
  lookup: MockLookup,
): Hit[] {
  return statusesOf(fn, file, lookup, new Set());
}

export function isFunctionLike(node: ts.Node): node is ts.FunctionLikeDeclaration {
  return isFn(node);
}
