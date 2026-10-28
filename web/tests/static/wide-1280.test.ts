/**
 * AC-G-9 自动部分。Safari 人工抽测不在本文件。
 * jsdom has no layout, so static only.
 * 扫描 web/src/app 与 web/src/components 的 Tailwind 类，禁止 min-w-[Npx] 与 w-[Npx]（N>1280）。
 * 读取 web/src/lib/responsive.tsx 的 SHELL_*。三栏在 SHELL_ASIDE_MIN 同时出现时，
 * AppShell 主导航、栏 2、右栏的固定宽度之和必须 <= 1280。主区是 flex-1 min-w-0，不计入。
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const DESKTOP = 1280;
/** Tailwind 默认间距未在 tailwind.config.ts 里替换：1 单位 = 0.25rem = 4px。 */
const UNIT_PX = 4;
/** 默认断点。本仓库只替换 colors / fontSize 等键，screens 仍是默认值。 */
const SCREENS: Record<string, number> = { sm: 640, md: 768, lg: 1024, xl: 1280, '2xl': 1536 };
const SOURCE_EXT = /\.(?:[cm]?tsx?|jsx?)$/;
const WEB = path.resolve(__dirname, '../..');
const SCAN_ROOTS = ['src/app', 'src/components'];
const WIDTH_CLASS = /(?<![A-Za-z0-9-])(?:[A-Za-z0-9_[\]-]*:)*!?(min-w|w)-\[(\d+(?:\.\d+)?)px\]/gi;

type Source = { rel: string; text: string };
type Hit = { file: string; line: number; detail: string };

function walk(dir: string, out: string[]): void {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (ent.name !== 'node_modules' && ent.name !== '.next') walk(full, out);
      continue;
    }
    if (SOURCE_EXT.test(ent.name)) out.push(full);
  }
}

function lineAt(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index; i += 1) if (text.charCodeAt(i) === 10) line += 1;
  return line;
}

function loadSources(): Source[] {
  const files: string[] = [];
  for (const rel of SCAN_ROOTS) walk(path.join(WEB, rel), files);
  return files.map((abs) => ({
    rel: path.relative(WEB, abs).replaceAll('\\', '/'),
    text: fs.readFileSync(abs, 'utf8'),
  }));
}

/** 大于 1280 的任意像素宽度。max-w 不撑出横向滚动，不在此列。 */
function wideHits(files: readonly Source[]): Hit[] {
  const hits: Hit[] = [];
  const re = new RegExp(WIDTH_CLASS.source, 'gi');
  for (const file of files) {
    for (const match of file.text.matchAll(re)) {
      const kind = match[1];
      const raw = match[2];
      if (!kind || !raw || match.index === undefined) continue;
      const px = Number(raw);
      if (!(px > DESKTOP)) continue;
      hits.push({
        file: file.rel,
        line: lineAt(file.text, match.index),
        detail: `${kind} ${px}px`,
      });
    }
  }
  hits.sort(
    (a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.detail.localeCompare(b.detail),
  );
  return hits;
}

function formatHits(hits: readonly Hit[]): string[] {
  return hits.map((hit) => `${hit.file}:${hit.line} ${hit.detail}`);
}

function readShell(text: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const match of text.matchAll(/export const (SHELL_[A-Z0-9_]+) = (\d+);/g)) {
    const name = match[1];
    const raw = match[2];
    if (!name || !raw) continue;
    out[name] = Number(raw);
  }
  return out;
}

function classNames(source: string, tag: string): string[] {
  const re = new RegExp(`<${tag}\\b[^>]*className="([^"]+)"`, 'g');
  return [...source.matchAll(re)].flatMap((match) => (match[1] ? [match[1]] : []));
}

function screenMin(variant: string): number | null {
  if (!variant) return 0;
  const arbitrary = /^min-\[(\d+(?:\.\d+)?)px\]$/.exec(variant);
  if (arbitrary?.[1]) return Number(arbitrary[1]);
  return Object.prototype.hasOwnProperty.call(SCREENS, variant) ? SCREENS[variant] : null;
}

/** 该视口下生效的 w-* / w-[Npx]。hover 之类未知变体跳过。 */
function widthAt(className: string, viewport: number): number | null {
  let best: { min: number; px: number } | null = null;
  const re = /(?:^|\s)([\w[\]-]*:)?!?w-(?:\[(\d+(?:\.\d+)?)px\]|(\d+))(?=\s|$)/g;
  for (const match of className.matchAll(re)) {
    const min = screenMin((match[1] ?? '').replace(/:$/, ''));
    if (min === null || min > viewport) continue;
    const px = match[2] !== undefined ? Number(match[2]) : Number(match[3]) * UNIT_PX;
    if (!best || min >= best.min) best = { min, px };
  }
  return best?.px ?? null;
}

/** hidden + md:flex / lg:block / xl:block：栏开始显示的视口。没有 hidden 则始终显示。 */
function displayMin(className: string): number {
  if (!/(?:^|\s)hidden(?:\s|$)/.test(className)) return 0;
  let min: number | null = null;
  const re = /(?:^|\s)([\w[\]-]+):(block|flex|inline-flex|grid)(?=\s|$)/g;
  for (const match of className.matchAll(re)) {
    const bp = screenMin(match[1] ?? '');
    if (bp === null) continue;
    if (min === null || bp < min) min = bp;
  }
  if (min === null) throw new Error(`hidden without a display breakpoint: ${className}`);
  return min;
}

function fixedColumns(source: string, viewport: number): { px: number; show: number }[] {
  const columns: { px: number; show: number }[] = [];
  for (const tag of ['nav', 'section', 'aside']) {
    const sized = classNames(source, tag).flatMap((cls) => {
      const px = widthAt(cls, viewport);
      return px === null ? [] : [{ px, show: displayMin(cls) }];
    });
    if (sized.length !== 1) {
      throw new Error(`${tag}: expected one fixed width at ${viewport}, got ${sized.length}`);
    }
    const column = sized[0];
    if (!column) throw new Error(`${tag}: missing width`);
    columns.push(column);
  }
  return columns;
}

describe('AC-G-9 宽 1280 静态', () => {
  it('AC-G-9 禁止 app 与 components 里大于 1280px 的 min-w-[Npx] 与 w-[Npx]', () => {
    const sample = wideHits([
      {
        rel: 'fixture.tsx',
        text: 'w-[1280px] min-w-[1280px] max-w-[2000px] min-w-[1281px] sm:!w-[1400px] min-[1280px]:w-[1300px]',
      },
    ]);
    expect(formatHits(sample)).toEqual([
      'fixture.tsx:1 min-w 1281px',
      'fixture.tsx:1 w 1300px',
      'fixture.tsx:1 w 1400px',
    ]);
    expect(formatHits(wideHits(loadSources()))).toEqual([]);
  });

  it('AC-G-9 读出 SHELL 常量，三栏固定宽度之和不超过 1280', () => {
    const shell = readShell(fs.readFileSync(path.join(WEB, 'src/lib/responsive.tsx'), 'utf8'));
    const asideMin = shell.SHELL_ASIDE_MIN;
    const secondaryMin = shell.SHELL_SECONDARY_MIN;
    expect(secondaryMin).toEqual(expect.any(Number));
    expect(asideMin).toEqual(expect.any(Number));
    expect(secondaryMin).toBeLessThanOrEqual(asideMin);
    expect(asideMin).toBeLessThanOrEqual(DESKTOP);
    const appShell = fs.readFileSync(path.join(WEB, 'src/components/shell/AppShell.tsx'), 'utf8');
    const columns = fixedColumns(appShell, asideMin);
    expect(columns).toHaveLength(3);
    expect(columns.map((column) => column.show)).toEqual([SCREENS.md, secondaryMin, asideMin]);
    const sum = columns.reduce((total, column) => total + column.px, 0);
    expect(sum).toBeLessThanOrEqual(DESKTOP);
  });
});
