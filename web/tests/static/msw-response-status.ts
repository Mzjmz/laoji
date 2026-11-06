/**
 * openapi paths 与 MSW 响应状态对照。
 * 读源码的函数在 msw-status-read.ts。两份都不与 T52-02 的 scripts/check-error-codes.ts 共用。
 * 只读 spec 和 handler 源码，不改 handler。
 */
import ts from 'typescript';
import {
  indexMockSources,
  isFunctionLike,
  lineOf,
  readReturnStatuses,
  type Hit,
  type SourceText,
} from './msw-status-read';

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;

export type OperationContract = {
  operationId: string;
  method: string;
  path: string;
  statuses: number[];
};

export type RouteSuccess = {
  method: string;
  path: string;
  status: number;
};

export type HandlerStatus = {
  method: string;
  path: string;
  status: number;
  file: string;
  line: number;
  handlerFile: string;
  handlerLine: number;
  generic: boolean;
};

export type StatusHit = {
  operationId: string;
  method: string;
  path: string;
  status: number;
  file: string;
  line: number;
  handlerFile: string;
  handlerLine: number;
  listed: number[];
};

export type MswStatusReport = {
  missing: StatusHit[];
  /** 不在该 operation 的 responses 里，但属于 x-error-codes 的状态。手写 handler，不含通用桩。 */
  allowedBySharedError: StatusHit[];
  unmatched: HandlerStatus[];
  unresolved: string[];
  operationsWithoutHandler: string[];
};

type PathRef = { kind: 'one'; path: string } | { kind: 'routes' };

function leadingStatus(value: unknown): number | null {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 100 && value <= 599) {
    return value;
  }
  if (typeof value === 'string') {
    const matched = /^(\d{3})(?:\s|$)/.exec(value);
    if (matched?.[1]) return Number(matched[1]);
  }
  return null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

export function sharedErrorStatuses(spec: unknown): number[] {
  const root = asRecord(spec);
  const info = asRecord(root?.info);
  const table = asRecord(info?.['x-error-codes']);
  if (!table) throw new Error('openapi info.x-error-codes missing');
  const statuses = new Set<number>();
  for (const [code, value] of Object.entries(table)) {
    const status = leadingStatus(value);
    if (status === null) throw new Error(`no x-error-codes status for ${code}`);
    statuses.add(status);
  }
  return [...statuses].sort((a, b) => a - b);
}

export function operationContracts(spec: unknown): OperationContract[] {
  const root = asRecord(spec);
  const paths = asRecord(root?.paths);
  if (!paths) throw new Error('openapi paths missing');
  const operations: OperationContract[] = [];
  for (const [path, item] of Object.entries(paths)) {
    const pathItem = asRecord(item);
    if (!pathItem) continue;
    for (const method of METHODS) {
      const op = asRecord(pathItem[method]);
      if (!op) continue;
      const responses = asRecord(op.responses) ?? {};
      const statuses = Object.keys(responses)
        .filter((key) => /^\d{3}$/.test(key))
        .map(Number)
        .sort((a, b) => a - b);
      const operationId =
        typeof op.operationId === 'string' && op.operationId.length > 0
          ? op.operationId
          : `${method} ${path}`;
      operations.push({ operationId, method, path, statuses });
    }
  }
  return operations;
}

/** 去掉 mock 前缀，把 :id 收成 {id}，好和 openapi 路径比。 */
export function normalizeMockPath(raw: string): string {
  let path = raw.trim();
  path = path.replace(/^\*\//, '/');
  path = path.replace(/^\/api\/v1(?=\/|$)/, '');
  path = path.replace(/^\/api(?=\/|$)/, '');
  if (!path.startsWith('/')) path = `/${path}`;
  path = path.replace(/:([A-Za-z_][A-Za-z0-9_]*)/g, '{$1}');
  if (path.length > 1) path = path.replace(/\/+$/, '');
  return path;
}

export function pathsMatch(left: string, right: string): boolean {
  const a = left.split('/');
  const b = right.split('/');
  if (a.length !== b.length) return false;
  return a.every((segment, index) => {
    const other = b[index];
    if (segment === other) return true;
    return segment.startsWith('{') && segment.endsWith('}') && !!other?.startsWith('{');
  });
}

function pathOf(arg: ts.Expression): PathRef | null {
  if (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) {
    return { kind: 'one', path: normalizeMockPath(arg.text) };
  }
  if (ts.isTemplateExpression(arg)) {
    const pieces = [arg.head.text, ...arg.templateSpans.map((span) => span.literal.text)];
    return { kind: 'one', path: normalizeMockPath(pieces.join('')) };
  }
  if (ts.isCallExpression(arg) && ts.isIdentifier(arg.expression)) {
    const name = arg.expression.text;
    const inner = arg.arguments[0];
    if ((name === 'p' || name === 'toMsw') && inner) {
      if (inner.getText().replace(/\s+/g, '') === 'r.path') return { kind: 'routes' };
      if (ts.isStringLiteral(inner) || ts.isNoSubstitutionTemplateLiteral(inner)) {
        return { kind: 'one', path: normalizeMockPath(inner.text) };
      }
    }
  }
  return null;
}

function findCallback(args: readonly ts.Expression[]): ts.FunctionLikeDeclaration | undefined {
  for (let index = args.length - 1; index >= 0; index -= 1) {
    const arg = args[index];
    if (arg && isFunctionLike(arg)) return arg;
  }
  return undefined;
}

function registrationOf(call: ts.CallExpression): { method: string; path: PathRef } | null {
  const callee = call.expression;
  if (ts.isPropertyAccessExpression(callee) && callee.expression.getText() === 'http') {
    if (callee.name.text === 'all') return null;
    const arg = call.arguments[0];
    if (!arg || !METHODS.includes(callee.name.text as (typeof METHODS)[number])) return null;
    const path = pathOf(arg);
    return path ? { method: callee.name.text, path } : null;
  }
  if (ts.isElementAccessExpression(callee) && callee.expression.getText() === 'http') {
    const arg = call.arguments[0];
    if (!arg) return null;
    const path = pathOf(arg);
    return path ? { method: 'generic', path } : null;
  }
  return null;
}

function looksLikeHttp(node: ts.CallExpression): boolean {
  const callee = node.expression;
  if (ts.isPropertyAccessExpression(callee) && callee.expression.getText() === 'http') {
    return (
      callee.name.text !== 'all' && METHODS.includes(callee.name.text as (typeof METHODS)[number])
    );
  }
  return ts.isElementAccessExpression(callee) && callee.expression.getText() === 'http';
}

export function handlerStatusesFromSources(
  files: SourceText[],
  routes: RouteSuccess[],
): { handlers: HandlerStatus[]; unresolved: string[] } {
  const { parsed, lookup } = indexMockSources(files);
  const handlers: HandlerStatus[] = [];
  const unresolved: string[] = [];
  const seen = new Set<string>();
  const add = (row: HandlerStatus) => {
    const key = `${row.method}|${row.path}|${row.status}|${row.file}:${row.line}|${row.handlerFile}:${row.handlerLine}|${row.generic}`;
    if (seen.has(key)) return;
    seen.add(key);
    handlers.push(row);
  };
  const place = (
    method: string,
    path: string,
    hit: Hit,
    handlerFile: string,
    handlerLine: number,
    generic: boolean,
    routeStatus?: number,
  ) => {
    if (hit.status === 'route') {
      if (routeStatus === undefined) return;
      add({
        method,
        path,
        status: routeStatus,
        file: handlerFile,
        line: hit.line,
        handlerFile,
        handlerLine,
        generic,
      });
      return;
    }
    add({
      method,
      path,
      status: hit.status,
      file: hit.file,
      line: hit.line,
      handlerFile,
      handlerLine,
      generic,
    });
  };
  for (const [file, source] of parsed) {
    const walk = (node: ts.Node) => {
      if (ts.isCallExpression(node)) {
        const registration = registrationOf(node);
        const callback = findCallback(node.arguments);
        const handlerLine = lineOf(node);
        if (registration && callback) {
          const hits = readReturnStatuses(callback, file, lookup);
          if (registration.method === 'generic' && registration.path.kind === 'routes') {
            for (const route of routes) {
              for (const hit of hits)
                place(route.method, route.path, hit, file, handlerLine, true, route.status);
            }
          } else if (registration.path.kind === 'one' && registration.method !== 'generic') {
            for (const hit of hits)
              place(registration.method, registration.path.path, hit, file, handlerLine, false);
          } else unresolved.push(`${file}:${handlerLine} unparsed registration`);
        } else if (looksLikeHttp(node)) {
          unresolved.push(`${file}:${handlerLine} unparsed http registration`);
        }
      }
      ts.forEachChild(node, walk);
    };
    walk(source);
  }
  return { handlers, unresolved };
}

function samePlace(hit: StatusHit): string {
  return `${hit.operationId}|${hit.status}|${hit.file}:${hit.line}|${hit.handlerFile}:${hit.handlerLine}`;
}

export function compareMswStatuses(
  operations: OperationContract[],
  handlers: HandlerStatus[],
  shared: number[],
  unresolved: string[],
): MswStatusReport {
  const sharedSet = new Set(shared);
  const missing: StatusHit[] = [];
  const allowedBySharedError: StatusHit[] = [];
  const unmatched: HandlerStatus[] = [];
  const operationsWithoutHandler: string[] = [];
  const missingSeen = new Set<string>();
  const allowedSeen = new Set<string>();
  for (const operation of operations) {
    const hits = handlers.filter(
      (handler) => handler.method === operation.method && pathsMatch(handler.path, operation.path),
    );
    if (hits.length === 0) operationsWithoutHandler.push(`${operation.method} ${operation.path}`);
    for (const handler of hits) {
      const row: StatusHit = {
        operationId: operation.operationId,
        method: operation.method,
        path: operation.path,
        status: handler.status,
        file: handler.file,
        line: handler.line,
        handlerFile: handler.handlerFile,
        handlerLine: handler.handlerLine,
        listed: operation.statuses,
      };
      if (operation.statuses.includes(handler.status)) continue;
      if (sharedSet.has(handler.status)) {
        if (handler.generic) continue;
        if (allowedSeen.has(samePlace(row))) continue;
        allowedSeen.add(samePlace(row));
        allowedBySharedError.push(row);
        continue;
      }
      if (missingSeen.has(samePlace(row))) continue;
      missingSeen.add(samePlace(row));
      missing.push(row);
    }
  }
  for (const handler of handlers) {
    if (handler.generic) continue;
    const matched = operations.some(
      (operation) =>
        operation.method === handler.method && pathsMatch(handler.path, operation.path),
    );
    if (!matched) unmatched.push(handler);
  }
  return { missing, allowedBySharedError, unmatched, unresolved, operationsWithoutHandler };
}

export function formatGap(hit: StatusHit): string {
  const listed = hit.listed.join(',');
  return `${hit.operationId} ${hit.method.toUpperCase()} ${hit.path} status ${hit.status} at ${hit.file}:${hit.line} (handler ${hit.handlerFile}:${hit.handlerLine}) listed [${listed}]`;
}
