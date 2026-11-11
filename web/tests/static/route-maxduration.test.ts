/**
 * route-maxduration：长请求路由必须导出 maxDuration。
 * 名单是全部应声明的 route.ts，含既有 9 处和 exports、files 的 POST。
 * 漏声明、秒数不对、名单外多声明，都失败。只读源码，不加载路由。
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const API = path.resolve(__dirname, '../../src/app/api');
const LINE = /^export const maxDuration = (\d+);$/;

/** 相对 web/src/app/api 的 route.ts，以及该路由的秒数。 */
const EXPECTED: Readonly<Record<string, number>> = {
  'v1/conversations/[conversationId]/messages/route.ts': 900,
  'v1/exports/route.ts': 300,
  'v1/files/route.ts': 300,
  'v1/job-cards/[jobCardId]/breakdown/route.ts': 900,
  'v1/job-cards/[jobCardId]/match/route.ts': 900,
  'v1/job-cards/[jobCardId]/questions/route.ts': 900,
  'v1/job-cards/[jobCardId]/retry/route.ts': 900,
  'v1/organize/route.ts': 900,
  'v1/organize/[taskId]/confirm/route.ts': 90,
  'v1/ppt/projects/[projectId]/generate/route.ts': 180,
  'v1/ppt/projects/[projectId]/outline/route.ts': 900,
};

function walkRoutes(dir: string): string[] {
  const found: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) found.push(...walkRoutes(full));
    else if (entry.isFile() && entry.name === 'route.ts') found.push(full);
  }
  return found;
}

function relativeRoute(file: string): string {
  return path.relative(API, file).replaceAll('\\', '/');
}

function declaredSeconds(text: string): number | null {
  const hits = text.split(/\r?\n/).filter((line) => LINE.test(line));
  if (hits.length === 0) return null;
  if (hits.length !== 1) return Number.NaN;
  return Number(LINE.exec(hits[0])?.[1]);
}

describe('route maxDuration', () => {
  it('名单里的每个路由都导出约定秒数', () => {
    const mismatches: string[] = [];
    for (const [rel, seconds] of Object.entries(EXPECTED)) {
      const file = path.join(API, rel);
      if (!fs.existsSync(file)) {
        mismatches.push(`${rel} missing file`);
        continue;
      }
      const actual = declaredSeconds(fs.readFileSync(file, 'utf8'));
      if (actual !== seconds) mismatches.push(`${rel} expected ${seconds} got ${String(actual)}`);
    }
    expect(mismatches).toEqual([]);
  });

  it('api 下没有名单以外的 route.ts 声明 maxDuration', () => {
    const expected = new Set(Object.keys(EXPECTED));
    const extra = walkRoutes(API)
      .map(relativeRoute)
      .filter((rel) => !expected.has(rel))
      .filter((rel) => declaredSeconds(fs.readFileSync(path.join(API, rel), 'utf8')) !== null)
      .sort();
    expect(extra).toEqual([]);
  });
});
