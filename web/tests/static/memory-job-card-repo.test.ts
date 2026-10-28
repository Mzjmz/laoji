/**
 * Q26-06：生产代码不得再增加进程内岗位卡仓库。
 * 扫描 web/src，跳过路径中的 mocks 目录，以及任意 repo/memory.ts。
 * 按文件数 `new MemoryJobCardRepo(` 与 `prepCardDb()`，每项必须小于等于白名单上限。
 * 上限取当前树、Q26-01、Q26-03 的较大值，这两支以任意顺序合并都不会变红。
 * 次数变少仍通过。以后切 Supabase 的 PR 只许把上限调低。
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

export const MEMORY_REPO_NEEDLES = ['new MemoryJobCardRepo(', 'prepCardDb()'] as const;

export type MemoryRepoNeedle = (typeof MEMORY_REPO_NEEDLES)[number];

export type SourceText = { path: string; text: string };

export type MemoryRepoCap = {
  file: string;
  needle: MemoryRepoNeedle;
  max: number;
  reason: string;
};

export type MemoryRepoCount = {
  file: string;
  needle: MemoryRepoNeedle;
  count: number;
};

/**
 * 上限是合并后的天花板，不是当前精确次数。
 * Q26-03 删掉 breakdown 的 new MemoryJobCardRepo(，改成一处 prepCardDb()。
 * Q26-01 保留 questions 的那一处调用，并在两条注释里写下 prepCardDb()。
 */
export const MEMORY_REPO_CAPS: readonly MemoryRepoCap[] = [
  {
    file: 'src/server/prep/cards.ts',
    needle: 'new MemoryJobCardRepo(',
    max: 1,
    reason: 'PrepCardDb 未注入仓库时构造唯一的进程内岗位卡仓库',
  },
  {
    file: 'src/server/prep/cards.ts',
    needle: 'prepCardDb()',
    max: 1,
    reason: 'authed() 读取当前进程内的 PrepCardDb',
  },
  {
    file: 'src/server/prep/breakdown.ts',
    needle: 'new MemoryJobCardRepo(',
    max: 1,
    reason: '当前 breakdownCards() 懒创建独立仓库；Q26-03 会去掉这一处，少了仍通过',
  },
  {
    file: 'src/server/prep/breakdown.ts',
    needle: 'prepCardDb()',
    max: 1,
    reason: 'Q26-03 在未注入时回落 prepCardDb().repo；当前是 0，合并后是 1',
  },
  {
    file: 'src/server/prep/match-service.ts',
    needle: 'new MemoryJobCardRepo(',
    max: 1,
    reason: 'matchCards() 懒创建独立仓库；Q26-01 与 Q26-03 都不增加',
  },
  {
    file: 'src/server/prep/match-service.ts',
    needle: 'prepCardDb()',
    max: 1,
    reason: 'repoHolding 在注入仓库没有这张卡时读共享 prepCardDb().repo',
  },
  {
    file: 'src/server/prep/questions-service.ts',
    needle: 'prepCardDb()',
    max: 3,
    reason: 'questionCards() 回落一处 prepCardDb().repo；Q26-01 的两条注释再各写一次，合并后共 3',
  },
  {
    file: 'src/server/prep/retry.ts',
    needle: 'prepCardDb()',
    max: 1,
    reason: 'retryJobCard 读取共享 prepCardDb()；Q26-01 与 Q26-03 都不增加',
  },
];

const SOURCE_EXT = /\.(?:[cm]?tsx?|jsx?|mjs|cjs)$/;

/** Q26-01 questions-service.ts 注释里多出来的两处文本。 */
const Q26_01_NOTES = [
  '/** 测试注入。传入 null 恢复 prepCardDb().repo。PREP_REPO=supabase 时路由传入的仓库优先。 */',
  ' * 未设置或 memory 时返回 undefined，押题继续用注入仓库或 prepCardDb().repo。',
].join('\n');

const Q26_03_BEFORE = 'return (cards ??= new MemoryJobCardRepo());';
const Q26_03_AFTER = 'return cards ?? prepCardDb().repo;';

export function isExcludedMemoryRepoPath(file: string): boolean {
  const norm = file.replaceAll('\\', '/');
  if (norm === 'repo/memory.ts' || norm.endsWith('/repo/memory.ts')) return true;
  return norm.split('/').includes('mocks');
}

export function countNeedle(text: string, needle: string): number {
  let count = 0;
  let from = 0;
  while (from < text.length) {
    const at = text.indexOf(needle, from);
    if (at < 0) break;
    count += 1;
    from = at + needle.length;
  }
  return count;
}

export function countMemoryRepoCalls(files: readonly SourceText[]): MemoryRepoCount[] {
  const out: MemoryRepoCount[] = [];
  for (const file of files) {
    const rel = file.path.replaceAll('\\', '/');
    if (isExcludedMemoryRepoPath(rel)) continue;
    for (const needle of MEMORY_REPO_NEEDLES) {
      const count = countNeedle(file.text, needle);
      if (count > 0) out.push({ file: rel, needle, count });
    }
  }
  out.sort((a, b) => a.file.localeCompare(b.file) || a.needle.localeCompare(b.needle));
  return out;
}

export function memoryRepoOverCap(
  counts: readonly MemoryRepoCount[],
  caps: readonly MemoryRepoCap[] = MEMORY_REPO_CAPS,
): string[] {
  const allowed = new Map<string, MemoryRepoCap>();
  for (const cap of caps) {
    const key = `${cap.file}\0${cap.needle}`;
    if (allowed.has(key)) throw new Error(`duplicate cap ${cap.file} ${cap.needle}`);
    allowed.set(key, cap);
  }
  const lines: string[] = [];
  for (const row of counts) {
    const cap = allowed.get(`${row.file}\0${row.needle}`);
    if (!cap) {
      lines.push(`${row.file} ${row.needle} ×${row.count} 不在白名单`);
      continue;
    }
    if (row.count > cap.max) {
      lines.push(`${row.file} ${row.needle} ×${row.count} 超过上限 ${cap.max}（${cap.reason}）`);
    }
  }
  return lines;
}

export function loadWebSrc(srcDir: string): SourceText[] {
  const files: SourceText[] = [];
  const walk = (abs: string, rel: string) => {
    for (const ent of fs.readdirSync(abs, { withFileTypes: true })) {
      const child = rel ? `${rel}/${ent.name}` : ent.name;
      const absChild = path.join(abs, ent.name);
      if (ent.isDirectory()) {
        if (ent.name === 'mocks' || ent.name === 'node_modules') continue;
        walk(absChild, child);
        continue;
      }
      if (!ent.isFile() || !SOURCE_EXT.test(ent.name)) continue;
      const posix = `src/${child.replaceAll('\\', '/')}`;
      if (isExcludedMemoryRepoPath(posix)) continue;
      files.push({ path: posix, text: fs.readFileSync(absChild, 'utf8') });
    }
  };
  walk(srcDir, '');
  return files;
}

function replaceFile(files: readonly SourceText[], file: string, text: string): SourceText[] {
  let found = false;
  const next = files.map((item) => {
    if (item.path !== file) return item;
    found = true;
    return { path: item.path, text };
  });
  if (!found) throw new Error(`missing ${file}`);
  return next;
}

describe('Q26-06 内存岗位卡调用上限', () => {
  const srcDir = path.resolve(__dirname, '../../src');

  it('白名单每条都有原因，且上限是正整数', () => {
    const keys = new Set<string>();
    for (const cap of MEMORY_REPO_CAPS) {
      expect(cap.reason.trim().length).toBeGreaterThan(0);
      expect(Number.isInteger(cap.max)).toBe(true);
      expect(cap.max).toBeGreaterThan(0);
      expect(isExcludedMemoryRepoPath(cap.file)).toBe(false);
      const key = `${cap.file}\0${cap.needle}`;
      expect(keys.has(key)).toBe(false);
      keys.add(key);
    }
  });

  it('mocks 与 repo/memory.ts 里的调用不计数', () => {
    const text = 'new MemoryJobCardRepo();\nprepCardDb();\n';
    expect(
      countMemoryRepoCalls([
        { path: 'src/mocks/prep.ts', text },
        { path: 'src/server/prep/repo/memory.ts', text },
        { path: 'src/server/kb/repo/memory.ts', text },
      ]),
    ).toEqual([]);
  });

  it('新文件里的一次调用会失败', () => {
    const lines = memoryRepoOverCap(
      countMemoryRepoCalls([
        { path: 'src/server/prep/extra.ts', text: 'const db = prepCardDb();' },
      ]),
    );
    expect(lines).toEqual(['src/server/prep/extra.ts prepCardDb() ×1 不在白名单']);
  });

  it('web/src 的 new MemoryJobCardRepo( 与 prepCardDb() 不超过白名单上限', () => {
    const files = loadWebSrc(srcDir);
    expect(files.length).toBeGreaterThan(10);
    expect(files.some((file) => file.path === 'src/server/prep/cards.ts')).toBe(true);
    expect(files.some((file) => file.path.split('/').includes('mocks'))).toBe(false);
    expect(files.some((file) => file.path.endsWith('repo/memory.ts'))).toBe(false);
    expect(memoryRepoOverCap(countMemoryRepoCalls(files))).toEqual([]);
  });

  it('Q26-01 与 Q26-03 的调用形状同时落在上限内，再多一次就失败', () => {
    const before = countMemoryRepoCalls([
      { path: 'src/server/prep/breakdown.ts', text: `${Q26_03_BEFORE}\n` },
    ]);
    expect(memoryRepoOverCap(before)).toEqual([]);

    const files = loadWebSrc(srcDir);
    const breakdown = files.find((file) => file.path === 'src/server/prep/breakdown.ts');
    const questions = files.find((file) => file.path === 'src/server/prep/questions-service.ts');
    if (!breakdown || !questions) throw new Error('missing prep sources');
    const swapped = breakdown.text.includes(Q26_03_BEFORE)
      ? breakdown.text.replace(Q26_03_BEFORE, Q26_03_AFTER)
      : breakdown.text;
    expect(swapped.includes(Q26_03_AFTER)).toBe(true);
    expect(countNeedle(swapped, 'prepCardDb()')).toBe(1);
    expect(countNeedle(swapped, 'new MemoryJobCardRepo(')).toBeLessThanOrEqual(1);

    const noted = questions.text.includes('恢复 prepCardDb().repo')
      ? questions.text
      : `${questions.text}\n${Q26_01_NOTES}\n`;
    expect(countNeedle(noted, 'prepCardDb()')).toBe(3);
    const merged = replaceFile(replaceFile(files, breakdown.path, swapped), questions.path, noted);
    expect(memoryRepoOverCap(countMemoryRepoCalls(merged))).toEqual([]);

    const breakdownOver = replaceFile(merged, breakdown.path, `${swapped}\nprepCardDb();\n`);
    expect(memoryRepoOverCap(countMemoryRepoCalls(breakdownOver)).join('\n')).toContain(
      'src/server/prep/breakdown.ts prepCardDb() ×2 超过上限 1',
    );
    const questionsOver = replaceFile(merged, questions.path, `${noted}\nprepCardDb();\n`);
    expect(memoryRepoOverCap(countMemoryRepoCalls(questionsOver)).join('\n')).toContain(
      'src/server/prep/questions-service.ts prepCardDb() ×4 超过上限 3',
    );
  });

  it('在已达上限的生产文件再追加一次调用会失败', () => {
    const files = loadWebSrc(srcDir);
    const cards = files.find((file) => file.path === 'src/server/prep/cards.ts');
    if (!cards) throw new Error('missing cards.ts');
    const extra = replaceFile(files, cards.path, `${cards.text}\nnew MemoryJobCardRepo();\n`);
    expect(memoryRepoOverCap(countMemoryRepoCalls(extra)).join('\n')).toContain(
      'src/server/prep/cards.ts new MemoryJobCardRepo( ×2 超过上限 1',
    );
  });
});
