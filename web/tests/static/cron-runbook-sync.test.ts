/**
 * T34-02：每日清理的任务名三处必须一致。只读文件，不发请求。
 * (a) web/src/server/cron/jobs.ts 里 CRON_JOBS 的键。
 * (b) .github/workflows/daily.yml 里 `for job in ...` 的名单。
 * (c) docs/ops/上线runbook.md 第 2 节，从 cleanup 条目到「手动触发」之前，
 *     用顿号连起来的那一串反引号任务名。这一段只允许有一串。
 * 三边集合不同，或同一边写了两次，就报 missing、extra、duplicate。
 * B-3 若在 CRON_JOBS 注册新任务，必须同时改 daily.yml 和这份 runbook。
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '../../..');
const JOBS = path.join(ROOT, 'web/src/server/cron/jobs.ts');
const DAILY = path.join(ROOT, '.github/workflows/daily.yml');
const RUNBOOK = path.join(ROOT, 'docs/ops/上线runbook.md');

const JOB_LIST = /(?:`[A-Za-z_][\w$]*`、)+`[A-Za-z_][\w$]*`/g;

export type NameGroup = { label: string; names: readonly string[] };

function read(file: string): string {
  return fs.readFileSync(file, 'utf8');
}

function skipSpace(source: string, index: number): number {
  let cursor = index;
  while (cursor < source.length && /\s/.test(source[cursor] ?? '')) cursor += 1;
  return cursor;
}

function readToken(source: string, index: number): { value: string; end: number } | null {
  const quote = source[index] ?? '';
  if (quote === '"' || quote === "'" || quote === '`') {
    let cursor = index + 1;
    let value = '';
    while (cursor < source.length) {
      const char = source[cursor] ?? '';
      if (char === '\\') {
        value += source[cursor + 1] ?? '';
        cursor += 2;
        continue;
      }
      if (char === quote) return { value, end: cursor + 1 };
      value += char;
      cursor += 1;
    }
    return null;
  }
  const matched = /^[A-Za-z_][\w$]*/.exec(source.slice(index));
  if (!matched) return null;
  return { value: matched[0], end: index + matched[0].length };
}

/** CRON_JOBS 对象第一层的键。值里面的冒号不算任务名。 */
export function cronJobNames(source: string): string[] {
  const marker = source.indexOf('export const CRON_JOBS');
  if (marker < 0) throw new Error('cron/jobs.ts 没有 export const CRON_JOBS');
  const eq = source.indexOf('=', marker);
  if (eq < 0) throw new Error('CRON_JOBS 没有赋值');
  const open = source.indexOf('{', eq);
  if (open < 0) throw new Error('CRON_JOBS 没有对象体');
  const names: string[] = [];
  let depth = 1;
  let index = open + 1;
  while (index < source.length && depth > 0) {
    const char = source[index] ?? '';
    const next = source[index + 1] ?? '';
    if (char === '/' && next === '/') {
      const eol = source.indexOf('\n', index);
      index = eol < 0 ? source.length : eol + 1;
      continue;
    }
    if (char === '/' && next === '*') {
      const end = source.indexOf('*/', index + 2);
      index = end < 0 ? source.length : end + 2;
      continue;
    }
    if (char === '"' || char === "'" || char === '`') {
      const token = readToken(source, index);
      if (!token) throw new Error('CRON_JOBS 里有未结束的字符串');
      if (depth === 1 && source[skipSpace(source, token.end)] === ':') names.push(token.value);
      index = token.end;
      continue;
    }
    if (char === '{') {
      depth += 1;
      index += 1;
      continue;
    }
    if (char === '}') {
      depth -= 1;
      index += 1;
      continue;
    }
    if (depth === 1 && /[A-Za-z_]/.test(char)) {
      const token = readToken(source, index);
      if (!token) throw new Error('CRON_JOBS 任务名读失败');
      if (source[skipSpace(source, token.end)] === ':') names.push(token.value);
      index = token.end;
      continue;
    }
    index += 1;
  }
  if (depth !== 0) throw new Error('CRON_JOBS 对象没有结束');
  if (names.length === 0) throw new Error('CRON_JOBS 没有任务名');
  return names;
}

/** daily.yml 里唯一一处 `for job in a b c;`。 */
export function workflowJobNames(source: string): string[] {
  const found = [...source.matchAll(/^[ \t]*for[ \t]+job[ \t]+in[ \t]+([^;\n]+);/gm)];
  if (found.length !== 1) {
    throw new Error(`daily.yml 的 for job in 应有 1 处，实际 ${found.length}`);
  }
  const body = found[0]?.[1] ?? '';
  const names = body
    .trim()
    .split(/\s+/)
    .filter((name) => name.length > 0);
  if (names.length === 0) throw new Error('daily.yml 的 for job in 没有任务名');
  return names;
}

function cleanupSection(source: string): string {
  const lines = source.split(/\r?\n/);
  const heading = lines.findIndex((line) => line.trim() === '## 2. daily.yml');
  if (heading < 0) throw new Error('runbook 没有 ## 2. daily.yml');
  let start = -1;
  for (let index = heading + 1; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    if (line.startsWith('## ')) break;
    if (line.startsWith('- `cleanup`')) {
      start = index;
      break;
    }
  }
  if (start < 0) throw new Error('runbook 没有 cleanup 条目');
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    if (line.startsWith('## ') || line.startsWith('手动触发')) {
      end = index;
      break;
    }
  }
  return lines.slice(start, end).join('\n');
}

/** 清理段里唯一一串用顿号连起来的反引号任务名。 */
export function runbookCleanupJobNames(source: string): string[] {
  const section = cleanupSection(source);
  const lists = [...section.matchAll(JOB_LIST)];
  if (lists.length !== 1) {
    throw new Error(`runbook 清理段的任务名列举应有 1 串，实际 ${lists.length}`);
  }
  const text = lists[0]?.[0] ?? '';
  const names = [...text.matchAll(/`([A-Za-z_][\w$]*)`/g)].map((match) => match[1] ?? '');
  if (names.length === 0 || names.some((name) => name.length === 0)) {
    throw new Error('runbook 清理段没有任务名');
  }
  return names;
}

/** 以第一组为基准。空字符串表示三边集合相同且没有重复。 */
export function cronRunbookDiff(groups: readonly NameGroup[]): string {
  const problems: string[] = [];
  for (const group of groups) {
    const seen = new Set<string>();
    const duplicate: string[] = [];
    for (const name of group.names) {
      if (seen.has(name)) duplicate.push(name);
      seen.add(name);
    }
    if (duplicate.length > 0) {
      problems.push(`${group.label} duplicate: ${[...new Set(duplicate)].sort().join(', ')}`);
    }
  }
  const base = groups[0];
  if (!base) return 'missing name groups';
  const expected = new Set(base.names);
  for (const group of groups.slice(1)) {
    const actual = new Set(group.names);
    const missing = [...expected].filter((name) => !actual.has(name)).sort();
    const extra = [...actual].filter((name) => !expected.has(name)).sort();
    if (missing.length > 0) problems.push(`${group.label} missing: ${missing.join(', ')}`);
    if (extra.length > 0) problems.push(`${group.label} extra: ${extra.join(', ')}`);
  }
  if (problems.length === 0) return '';
  const lists = groups.map((group) => `${group.label}: ${group.names.join(', ')}`);
  return [...lists, ...problems].join('\n');
}

function liveGroups(runbook = read(RUNBOOK)): NameGroup[] {
  return [
    { label: 'cron/jobs.ts', names: cronJobNames(read(JOBS)) },
    { label: 'daily.yml', names: workflowJobNames(read(DAILY)) },
    { label: 'runbook', names: runbookCleanupJobNames(runbook) },
  ];
}

describe('cron runbook sync', () => {
  it('cron/jobs.ts、daily.yml 与上线 runbook 的清理任务名集合相同', () => {
    expect(cronRunbookDiff(liveGroups())).toBe('');
  });

  it('从 runbook 去掉一个任务名后报告 missing', () => {
    const text = read(RUNBOOK);
    const listed = '`cleanup_parse_failed`、`reembed`、`purge_soft_deleted`';
    const edited = text.replace(listed, '`cleanup_parse_failed`、`purge_soft_deleted`');
    expect(edited).not.toBe(text);
    const report = cronRunbookDiff(liveGroups(edited));
    expect(report).toContain('runbook missing: reembed');
    expect(report).not.toContain('daily.yml missing');
    expect(report).not.toContain('daily.yml extra');
  });

  it('runbook 多写一个任务名后报告 extra', () => {
    const text = read(RUNBOOK);
    const edited = text.replace('`purge_soft_deleted`。', '`purge_soft_deleted`、`bridge_purge`。');
    expect(edited).not.toBe(text);
    const report = cronRunbookDiff(liveGroups(edited));
    expect(report).toContain('runbook extra: bridge_purge');
  });
});
