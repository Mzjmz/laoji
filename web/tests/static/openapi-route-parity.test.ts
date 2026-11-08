/**
 * T75-02：openapi paths 与 route.ts 的 HTTP 方法一一对应。
 * v1 目录对应 openapi path（server 已含 /api/v1）。
 * /health 的 route 在 api/health，openapi 把 server 写成 /api，按 path 对方法。
 * /internal/* 不在 openapi 里。路径参数按位置归一，忽略参数名。
 * 白名单每条都要有非空原因。空原因不算。不改 openapi，不改路由。
 */
import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '../../..');
const API_DIR = path.join(ROOT, 'web/src/app/api');
const OPENAPI = path.join(ROOT, 'api/openapi.yaml');

const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'trace'] as const;
type HttpMethod = (typeof HTTP_METHODS)[number];
type Scope = 'v1' | 'internal' | 'other';

type RouteOp = {
  method: HttpMethod;
  path: string;
  scope: Scope;
  file: string;
};

type SpecOp = {
  method: HttpMethod;
  path: string;
  deprecated: boolean;
};

type MethodException = {
  kind: 'deprecated' | 'internal';
  method: HttpMethod;
  path: string;
  reason: string;
};

type NameException = {
  routePath: string;
  openapiPath: string;
  reason: string;
};

/** deprecated 没有 route；internal 不进 openapi；files 只是参数名不同。 */
const METHOD_WHITELIST: readonly MethodException[] = [
  {
    kind: 'deprecated',
    method: 'get',
    path: '/ppt/projects/{projectId}/download',
    reason: 'openapi 标了 deprecated，一期不实现，没有 route.ts',
  },
  {
    kind: 'internal',
    method: 'post',
    path: '/internal/bridge/claim',
    reason: 'bridge worker 领取任务，不进公开 openapi',
  },
  {
    kind: 'internal',
    method: 'post',
    path: '/internal/bridge/jobs/{id}/complete',
    reason: 'bridge worker 完成回调，不进公开 openapi',
  },
  {
    kind: 'internal',
    method: 'post',
    path: '/internal/cron',
    reason: '定时任务入口，不进公开 openapi',
  },
  {
    kind: 'internal',
    method: 'put',
    path: '/internal/test/config',
    reason: '测试配置写入，不进公开 openapi',
  },
  {
    kind: 'internal',
    method: 'delete',
    path: '/internal/test/config',
    reason: '测试配置删除，不进公开 openapi',
  },
];

const NAME_WHITELIST: readonly NameException[] = [
  {
    routePath: '/files/{id}',
    openapiPath: '/files/{fileId}',
    reason: '路由目录是 [id]，openapi 参数名是 fileId，按位置归一后是同一路径',
  },
];

function isHttpMethod(value: string): value is HttpMethod {
  return (HTTP_METHODS as readonly string[]).includes(value);
}

function reasonOk(reason: string): boolean {
  return reason.trim().length > 0;
}

/** `{fileId}` 与 `{id}` 都变成 `{0}`，下一段参数是 `{1}`。 */
function normalizePath(pathname: string): string {
  let index = 0;
  return pathname.replace(/\{[^{}]+\}/g, () => `{${index++}}`);
}

function opKey(method: HttpMethod, pathname: string): string {
  return `${method} ${normalizePath(pathname)}`;
}

function label(method: HttpMethod, pathname: string): string {
  return `${method.toUpperCase()} ${pathname}`;
}

function segmentName(segment: string): string {
  const optional = /^\[\[(?:\.\.\.)?([^\]]+)\]\]$/.exec(segment);
  if (optional?.[1]) return `{${optional[1]}}`;
  const one = /^\[(?:\.\.\.)?([^\]]+)\]$/.exec(segment);
  if (one?.[1]) return `{${one[1]}}`;
  return segment;
}

function routePathOf(file: string): { scope: Scope; path: string } {
  const rel = path
    .relative(API_DIR, file)
    .replaceAll('\\', '/')
    .replace(/\/route\.ts$/, '');
  const parts = rel.split('/').filter((segment) => !/^\([^)]+\)$/.test(segment));
  const scope: Scope = parts[0] === 'v1' ? 'v1' : parts[0] === 'internal' ? 'internal' : 'other';
  const segs = (scope === 'v1' ? parts.slice(1) : parts).map(segmentName);
  return { scope, path: `/${segs.join('/')}` };
}

function methodsIn(source: string): HttpMethod[] {
  const text = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source;
  const found: HttpMethod[] = [];
  const re =
    /^export\s+(?:async\s+)?(?:function|const)\s+(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|TRACE)\b/gm;
  for (const matched of text.matchAll(re)) {
    const name = matched[1]?.toLowerCase() ?? '';
    if (isHttpMethod(name)) found.push(name);
  }
  return found;
}

function loadRoutes(apiDir = API_DIR): { ops: RouteOp[]; bare: string[] } {
  const ops: RouteOp[] = [];
  const bare: string[] = [];
  const walk = (dir: string): void => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full);
        continue;
      }
      if (ent.name !== 'route.ts') continue;
      const { scope, path: pathname } = routePathOf(full);
      const file = path.relative(ROOT, full).replaceAll('\\', '/');
      const methods = methodsIn(fs.readFileSync(full, 'utf8'));
      if (methods.length === 0) bare.push(file);
      for (const method of methods) ops.push({ method, path: pathname, scope, file });
    }
  };
  walk(apiDir);
  return { ops, bare };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function loadSpec(text = fs.readFileSync(OPENAPI, 'utf8')): SpecOp[] {
  const doc: unknown = parse(text);
  if (!isRecord(doc) || !isRecord(doc.paths)) throw new Error('openapi 没有 paths');
  const ops: SpecOp[] = [];
  for (const [pathname, item] of Object.entries(doc.paths)) {
    if (!isRecord(item)) throw new Error(`openapi path 不是对象: ${pathname}`);
    if ('$ref' in item) throw new Error(`openapi path 使用了 $ref: ${pathname}`);
    const pathDeprecated = item.deprecated === true;
    for (const method of HTTP_METHODS) {
      const op = item[method];
      if (!isRecord(op)) continue;
      ops.push({ method, path: pathname, deprecated: pathDeprecated || op.deprecated === true });
    }
  }
  return ops;
}

function compareParity(
  routes: readonly RouteOp[],
  spec: readonly SpecOp[],
  methodWhitelist: readonly MethodException[] = METHOD_WHITELIST,
  nameWhitelist: readonly NameException[] = NAME_WHITELIST,
  bare: readonly string[] = [],
): string[] {
  const gaps: string[] = [];
  const usedMethod = new Set<number>();
  const usedName = new Set<number>();

  for (const row of methodWhitelist) {
    if (!reasonOk(row.reason)) {
      gaps.push(`白名单原因是空的: ${row.kind} ${label(row.method, row.path)}`);
    }
  }
  nameWhitelist.forEach((row) => {
    if (!reasonOk(row.reason)) {
      gaps.push(`白名单原因是空的: param-name ${row.routePath} / ${row.openapiPath}`);
    }
  });

  const specBy = new Map<string, SpecOp>();
  for (const op of spec) {
    const key = opKey(op.method, op.path);
    const prev = specBy.get(key);
    if (prev) gaps.push(`openapi 归一后重复: ${label(op.method, prev.path)} 与 ${op.path}`);
    else specBy.set(key, op);
  }
  const routeBy = new Map<string, RouteOp>();
  for (const op of routes) {
    const key = opKey(op.method, op.path);
    const prev = routeBy.get(key);
    if (prev) gaps.push(`route 归一后重复: ${label(op.method, prev.path)} 与 ${op.path}`);
    else routeBy.set(key, op);
  }

  for (const file of bare) gaps.push(`route.ts 没有导出 HTTP 方法: ${file}`);

  for (const op of routes) {
    const specOp = specBy.get(opKey(op.method, op.path));
    if (!specOp) {
      const hit = methodWhitelist.findIndex(
        (row, index) =>
          row.kind === 'internal' &&
          reasonOk(row.reason) &&
          op.scope === 'internal' &&
          row.method === op.method &&
          row.path === op.path &&
          !usedMethod.has(index),
      );
      if (hit >= 0) usedMethod.add(hit);
      else gaps.push(`route 没有 openapi: ${label(op.method, op.path)} (${op.file})`);
      continue;
    }
    if (op.path !== specOp.path) {
      const hit = nameWhitelist.findIndex(
        (row) =>
          reasonOk(row.reason) && row.routePath === op.path && row.openapiPath === specOp.path,
      );
      if (hit >= 0) usedName.add(hit);
      else gaps.push(`参数名不一致且不在白名单: route ${op.path} openapi ${specOp.path}`);
    }
  }

  for (const op of spec) {
    if (routeBy.has(opKey(op.method, op.path))) continue;
    const hit = methodWhitelist.findIndex(
      (row, index) =>
        row.kind === 'deprecated' &&
        reasonOk(row.reason) &&
        op.deprecated &&
        row.method === op.method &&
        row.path === op.path &&
        !usedMethod.has(index),
    );
    if (hit >= 0) usedMethod.add(hit);
    else gaps.push(`openapi 没有 route.ts: ${label(op.method, op.path)}`);
  }

  methodWhitelist.forEach((row, index) => {
    if (!usedMethod.has(index)) {
      gaps.push(`白名单没有对应差异: ${row.kind} ${label(row.method, row.path)}`);
    }
  });
  nameWhitelist.forEach((row, index) => {
    if (!usedName.has(index)) {
      gaps.push(`白名单没有对应差异: param-name ${row.routePath} / ${row.openapiPath}`);
    }
  });
  return gaps;
}

describe('T75-02 openapi 与 route.ts', () => {
  const loaded = loadRoutes();
  const spec = loadSpec();
  const report = (
    routes: readonly RouteOp[],
    specOps: readonly SpecOp[],
    methods: readonly MethodException[] = METHOD_WHITELIST,
    names: readonly NameException[] = NAME_WHITELIST,
  ) => compareParity(routes, specOps, methods, names, loaded.bare);

  it('参数按位置归一，忽略参数名', () => {
    expect(normalizePath('/files/{id}')).toBe('/files/{0}');
    expect(normalizePath('/files/{fileId}')).toBe('/files/{0}');
    expect(normalizePath('/job-cards/{jobCardId}/questions/{questionId}')).toBe(
      '/job-cards/{0}/questions/{1}',
    );
    expect(normalizePath('/a/{x}/b')).not.toBe(normalizePath('/a/b/{x}'));
  });

  it('白名单只含 deprecated、internal 和 files 参数名，原因都不是空的', () => {
    expect(METHOD_WHITELIST.map((row) => `${row.kind} ${row.method} ${row.path}`).sort()).toEqual([
      'deprecated get /ppt/projects/{projectId}/download',
      'internal delete /internal/test/config',
      'internal post /internal/bridge/claim',
      'internal post /internal/bridge/jobs/{id}/complete',
      'internal post /internal/cron',
      'internal put /internal/test/config',
    ]);
    expect(NAME_WHITELIST.map((row) => `${row.routePath} ${row.openapiPath}`)).toEqual([
      '/files/{id} /files/{fileId}',
    ]);
    for (const row of METHOD_WHITELIST) expect(row.reason.trim().length).toBeGreaterThan(0);
    for (const row of NAME_WHITELIST) expect(row.reason.trim().length).toBeGreaterThan(0);
    expect(loaded.ops.filter((op) => op.scope === 'v1').length).toBeGreaterThan(40);
    expect(spec.length).toBeGreaterThan(40);
  });

  it('T75-02：v1 与 openapi 的路径和方法按参数位置一一对应，例外都在带原因的白名单', () => {
    expect(report(loaded.ops, spec)).toEqual([]);
  });

  it('删掉 openapi 或 route 的一条方法后变红', () => {
    const noSpec = spec.filter((op) => !(op.method === 'get' && op.path === '/quota'));
    expect(report(loaded.ops, noSpec)).toContain(
      'route 没有 openapi: GET /quota (web/src/app/api/v1/quota/route.ts)',
    );
    const noRoute = loaded.ops.filter((op) => !(op.method === 'get' && op.path === '/quota'));
    expect(report(noRoute, spec)).toContain('openapi 没有 route.ts: GET /quota');
  });

  it('多一个未写入 openapi 的 route 后变红', () => {
    const extra: RouteOp = {
      method: 'post',
      path: '/parity-probe',
      scope: 'v1',
      file: 'web/src/app/api/v1/parity-probe/route.ts',
    };
    expect(report([...loaded.ops, extra], spec)).toContain(
      'route 没有 openapi: POST /parity-probe (web/src/app/api/v1/parity-probe/route.ts)',
    );
  });

  it('空原因盖不住 deprecated 或新的 internal 路由', () => {
    const blank = METHOD_WHITELIST.map((row) =>
      row.kind === 'deprecated' ? { ...row, reason: ' ' } : row,
    );
    const gaps = report(loaded.ops, spec, blank);
    expect(gaps).toContain('白名单原因是空的: deprecated GET /ppt/projects/{projectId}/download');
    expect(gaps).toContain('openapi 没有 route.ts: GET /ppt/projects/{projectId}/download');
    const extra: RouteOp = {
      method: 'post',
      path: '/internal/parity-probe',
      scope: 'internal',
      file: 'web/src/app/api/internal/parity-probe/route.ts',
    };
    const hidden: MethodException = {
      kind: 'internal',
      method: 'post',
      path: '/internal/parity-probe',
      reason: '',
    };
    const internalGaps = report([...loaded.ops, extra], spec, [...METHOD_WHITELIST, hidden]);
    expect(internalGaps).toContain('白名单原因是空的: internal POST /internal/parity-probe');
    expect(internalGaps).toContain(
      'route 没有 openapi: POST /internal/parity-probe (web/src/app/api/internal/parity-probe/route.ts)',
    );
  });

  it('新的参数名差异不在白名单里就变红', () => {
    const renamed = loaded.ops.map((op) =>
      op.path === '/entries/{entryId}' ? { ...op, path: '/entries/{id}' } : op,
    );
    expect(report(renamed, spec)).toContain(
      '参数名不一致且不在白名单: route /entries/{id} openapi /entries/{entryId}',
    );
  });
});
