/**
 * openapi 每个 operation 的 responses，对照 MSW handler 实际返回的状态。
 * x-error-codes 的统一 Error 状态允许出现，即使该 operation 没有逐条列出。
 * http.all 注入器就是这张错误表，不记到单个 operation 上。
 * 只加测试，不改 handler。缺失项在断言里列出来。当前没有缺失，所以这条是普通 it。
 * GET /exports/{exportId}/file 只给 mock 的 download_url 回 zip，openapi 没有这条 operation。
 */
import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { ERROR_STATUS, ROUTES } from '@/mocks/generated/routes';
import {
  compareMswStatuses,
  formatGap,
  handlerStatusesFromSources,
  operationContracts,
  sharedErrorStatuses,
  type RouteSuccess,
} from './msw-response-status';

const ROOT = path.resolve(__dirname, '../../..');
const OPENAPI = path.join(ROOT, 'api/openapi.yaml');
const MOCKS = path.join(ROOT, 'web/src/mocks');

function loadMocks(): { path: string; text: string }[] {
  const out: { path: string; text: string }[] = [];
  const walk = (dir: string) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full);
        continue;
      }
      if (!ent.name.endsWith('.ts')) continue;
      const rel = path.relative(MOCKS, full).replaceAll('\\', '/');
      if (rel === 'generated/routes.ts') continue;
      out.push({ path: rel, text: fs.readFileSync(full, 'utf8') });
    }
  };
  walk(MOCKS);
  return out;
}

const routes: RouteSuccess[] = ROUTES.map((route) => ({
  method: route.method,
  path: route.path,
  status: route.status,
}));

describe('扫描器认 HttpResponse 和 err 的状态', () => {
  const routes: RouteSuccess[] = [{ method: 'post', path: '/widgets', status: 201 }];

  function report(text: string, listed: number[], shared: number[]) {
    const files = [{ path: 'handlers.ts', text }];
    const { handlers, unresolved } = handlerStatusesFromSources(files, routes);
    return {
      handlers,
      ...compareMswStatuses(
        [{ operationId: 'makeWidget', method: 'post', path: '/widgets', statuses: listed }],
        handlers,
        shared,
        unresolved,
      ),
    };
  }

  it('没写 status 的 json 是 200，写了的用那个数', () => {
    const { handlers, missing } = report(
      `
        export const handlers = [
          http.post(p('/widgets'), () => HttpResponse.json({ ok: true })),
          http.post(p('/widgets'), () => {
            return HttpResponse.json({ ok: true }, { status: 201 });
          }),
        ];
      `,
      [200, 201],
      [],
    );
    expect(handlers.map((row) => row.status).sort()).toEqual([200, 201]);
    expect(missing).toEqual([]);
  });

  it('跨行的 status 不会被看成 200', () => {
    const { handlers, missing } = report(
      `
        http.post(p('/widgets'), () =>
          HttpResponse.json(body, {
            status: 202,
            headers: { 'x-export-status': 'queued' },
          }),
        );
      `,
      [202],
      [],
    );
    expect(handlers.map((row) => row.status)).toEqual([202]);
    expect(missing).toEqual([]);
  });

  it('new HttpResponse 没写 status 是 200，写了用那个数', () => {
    const { handlers } = report(
      `
        const sse = (frames: string[]) =>
          new HttpResponse(frames, { headers: { 'Content-Type': 'text/event-stream' } });
        http.post(p('/widgets'), () => sse([]));
        http.post(p('/widgets'), () => new HttpResponse(null, { status: 204 }));
      `,
      [200, 204],
      [],
    );
    expect(handlers.map((row) => row.status).sort()).toEqual([200, 204]);
  });

  it('跟着 return 进到别的文件里的 helper', () => {
    const files = [
      {
        path: 'prep/upload.ts',
        text: `export function upload() { return err(418, 'TEAPOT'); }`,
      },
      {
        path: 'prep/handlers.ts',
        text: `
          import { upload } from './upload';
          http.post(p('/widgets'), ({ request }) => upload(request));
        `,
      },
    ];
    const { handlers, unresolved } = handlerStatusesFromSources(files, routes);
    const result = compareMswStatuses(
      [{ operationId: 'makeWidget', method: 'post', path: '/widgets', statuses: [201] }],
      handlers,
      [],
      unresolved,
    );
    expect(handlers).toEqual([
      expect.objectContaining({ status: 418, file: 'prep/upload.ts', path: '/widgets' }),
    ]);
    expect(result.missing.map((hit) => hit.status)).toEqual([418]);
  });

  it('const 接住再 return 的错误也算', () => {
    const { missing } = report(
      `
        function gate() { return err(409, 'STATE_CONFLICT'); }
        http.post(p('/widgets'), () => {
          const blocked = gate();
          if (blocked) return blocked;
          return HttpResponse.json({}, { status: 201 });
        });
      `,
      [201],
      [],
    );
    expect(missing.map((hit) => hit.status)).toEqual([409]);
  });

  it('x-error-codes 里的状态不算缺失，http.all 不记到 operation 上', () => {
    const { missing, allowedBySharedError } = report(
      `
        http.all(MOCK_BASE + '/*', () => err(418, 'TEAPOT'));
        http.post(p('/widgets'), () => err(404, 'NOT_FOUND'));
      `,
      [201],
      [404],
    );
    expect(missing).toEqual([]);
    expect(allowedBySharedError.map((hit) => hit.status)).toEqual([404]);
  });

  it(':param 对得上 {param}，通用桩用路由自己的成功状态', () => {
    const files = [
      {
        path: 'handlers.ts',
        text: `
          http.get(\`\${MOCK_BASE}/widgets/:widgetId\`, () => HttpResponse.json({ ok: true }));
          const generic = ROUTES.map((r) =>
            http[r.method](toMsw(r.path), async () => {
              return err(401, 'UNAUTHORIZED');
              return HttpResponse.json({}, { status: r.status });
            }),
          );
        `,
      },
    ];
    const localRoutes: RouteSuccess[] = [
      { method: 'get', path: '/widgets/{id}', status: 200 },
      { method: 'post', path: '/widgets', status: 201 },
    ];
    const { handlers, unresolved } = handlerStatusesFromSources(files, localRoutes);
    const result = compareMswStatuses(
      [
        { operationId: 'getWidget', method: 'get', path: '/widgets/{widgetId}', statuses: [200] },
        { operationId: 'makeWidget', method: 'post', path: '/widgets', statuses: [201] },
      ],
      handlers,
      [401],
      unresolved,
    );
    expect(unresolved).toEqual([]);
    expect(result.operationsWithoutHandler).toEqual([]);
    expect(result.missing).toEqual([]);
    const posted = handlers.filter((row) => row.method === 'post' && row.generic);
    expect(posted.map((row) => row.status).sort()).toEqual([201, 401]);
  });
});

describe('openapi 与 MSW 响应状态', () => {
  const spec = parse(fs.readFileSync(OPENAPI, 'utf8')) as unknown;
  const operations = operationContracts(spec);
  const shared = sharedErrorStatuses(spec);
  const mocks = loadMocks();
  const scanned = handlerStatusesFromSources(mocks, routes);
  const report = compareMswStatuses(operations, scanned.handlers, shared, scanned.unresolved);

  it('一期 paths 和生成的 ROUTES 是同一组 operation', () => {
    expect(operations.map((op) => `${op.method} ${op.path}`).sort()).toEqual(
      routes.map((route) => `${route.method} ${route.path}`).sort(),
    );
    expect(shared).toEqual([...new Set(Object.values(ERROR_STATUS))].sort((a, b) => a - b));
  });

  it('每个 operation 都有 MSW handler，路径都能解析', () => {
    expect(report.unresolved).toEqual([]);
    expect(report.operationsWithoutHandler).toEqual([]);
    // 这条不是一期 paths。200 和 404 留在 unmatched，不算缺失项。
    expect(
      [...new Set(report.unmatched.map((row) => `${row.method} ${row.path} ${row.status}`))].sort(),
    ).toEqual(['get /exports/{exportId}/file 200', 'get /exports/{exportId}/file 404']);
  });

  it('缺失项为空：MSW 状态都在 operation 的 responses 内，或属于 x-error-codes', () => {
    expect(report.missing.map(formatGap)).toEqual([]);
  });
});
