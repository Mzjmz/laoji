/**
 * AC-G-8（PRD §5 可访问性）对照 design-v7 颜色 token。
 * HEX 只从 web/src/app/globals.css 的 :root 读，颜色 token 名从 tailwind.config.ts 读。
 * 令牌表没有 --fg-1，正文是 --ink，所以 fg-1 用 --ink（若以后有 --fg-1 则优先它）。
 * 主按钮字色是 Button primary 变体的 text-primary-fg，底是 bg-primary。
 * 相对亮度与对比度按 WCAG 2，纯函数。不改 token。
 * 达不到本文件门槛的组合改用 it.fails 锁住。当前四组都达到门槛。
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const WEB = path.resolve(__dirname, '../..');
const GLOBALS = path.join(WEB, 'src/app/globals.css');
const TOKENS = path.join(WEB, 'tailwind.config.ts');
const BUTTON = path.join(WEB, 'src/components/ui/Button.tsx');

/** sRGB 通道转线性光。WCAG 2：≤0.04045 走除法，否则伽马 2.4。 */
export function srgbChannel(value: number): number {
  const s = value / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

export function hexToRgb(hex: string): [number, number, number] {
  const raw = hex.trim().toLowerCase();
  const body = raw.startsWith('#') ? raw.slice(1) : raw;
  const full = body.length === 3 ? body.replace(/./g, (ch) => ch + ch) : body;
  if (!/^[0-9a-f]{6}$/.test(full)) throw new Error(`opaque hex required: ${hex}`);
  return [
    parseInt(full.slice(0, 2), 16),
    parseInt(full.slice(2, 4), 16),
    parseInt(full.slice(4, 6), 16),
  ];
}

/** WCAG 相对亮度。黑为 0，白为 1。 */
export function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex);
  return 0.2126 * srgbChannel(r) + 0.7152 * srgbChannel(g) + 0.0722 * srgbChannel(b);
}

/** (较亮 + 0.05) / (较暗 + 0.05)。与前后景谁更深无关。 */
export function contrastRatio(foreground: string, background: string): number {
  const left = relativeLuminance(foreground);
  const right = relativeLuminance(background);
  const lighter = Math.max(left, right);
  const darker = Math.min(left, right);
  return (lighter + 0.05) / (darker + 0.05);
}

/** 只收 :root 里值为纯 HEX 的自定义属性。阴影里的 rgba 不算颜色 token。 */
export function parseRootHexVars(css: string): Map<string, string> {
  const block = css.match(/:root\s*\{([^}]*)\}/);
  const body = block?.[1];
  if (!body) throw new Error('globals.css has no :root block');
  const vars = new Map<string, string>();
  const re = /(--[a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{3,8})\b/g;
  for (const matched of body.matchAll(re)) {
    const name = matched[1];
    const hex = matched[2];
    if (!name || !hex) continue;
    vars.set(name, hex.toLowerCase());
  }
  return vars;
}

/** tailwind.config.ts 里交给 theme.colors 的 token 名（不含 white/black）。 */
export function parseColorTokenNames(source: string): string[] {
  const block = source.match(/const colors = Object\.fromEntries\(\s*\[([\s\S]*?)\]\.map/);
  const body = block?.[1];
  if (!body) throw new Error('tailwind color token list is missing');
  const names: string[] = [];
  for (const matched of body.matchAll(/'([^']+)'/g)) {
    const name = matched[1];
    if (name) names.push(name);
  }
  return names;
}

function loadColors(): Map<string, string> {
  return parseRootHexVars(fs.readFileSync(GLOBALS, 'utf8'));
}

/** fg-1 是正文。令牌表写的是 --ink。 */
function foreground1(vars: Map<string, string>): string | undefined {
  return vars.get('--fg-1') ?? vars.get('--ink');
}

function requireHex(vars: Map<string, string>, name: string): string {
  const hex = name === '--fg-1' ? foreground1(vars) : vars.get(name);
  if (!hex) throw new Error(`missing ${name}`);
  return hex;
}

function expectFloor(foreground: string, background: string, minimum: number): void {
  const ratio = contrastRatio(foreground, background);
  expect(ratio, `${ratio.toFixed(3)}:1`).toBeGreaterThanOrEqual(minimum);
}

describe('AC-G-8 design token contrast', () => {
  it('parses color variables from globals.css and token names from tailwind', () => {
    const sample =
      ':root { --bg: #AbC; --ink: #112233; --shadow-card: 0 1px rgba(0, 0, 0, 0.04); }';
    const sampleVars = parseRootHexVars(sample);
    expect(sampleVars.get('--bg')).toBe('#abc');
    expect(sampleVars.get('--ink')).toBe('#112233');
    expect(sampleVars.has('--shadow-card')).toBe(false);

    const vars = loadColors();
    const names = parseColorTokenNames(fs.readFileSync(TOKENS, 'utf8'));
    expect(names).toEqual(
      expect.arrayContaining(['bg', 'ink', 'fg-2', 'fg-3', 'primary', 'primary-fg']),
    );
    for (const name of names) {
      expect(vars.get(`--${name}`), name).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  it('WCAG relative luminance is 0 for black, 1 for white, and contrast 21', () => {
    expect(relativeLuminance('#000')).toBe(0);
    expect(relativeLuminance('#ffffff')).toBe(1);
    expect(contrastRatio('#000000', '#fff')).toBe(21);
    expect(relativeLuminance('#808080')).toBeCloseTo(0.2158605, 6);
  });

  it('AC-G-8 fg-1 (--ink) on --bg is at least 4.5', () => {
    const vars = loadColors();
    expectFloor(requireHex(vars, '--fg-1'), requireHex(vars, '--bg'), 4.5);
  });

  it('AC-G-8 fg-2 on --bg is at least 4.5', () => {
    const vars = loadColors();
    expectFloor(requireHex(vars, '--fg-2'), requireHex(vars, '--bg'), 4.5);
  });

  it('AC-G-8 primary button text on primary is at least 4.5', () => {
    const button = fs.readFileSync(BUTTON, 'utf8');
    expect(button).toMatch(/primary:\s*'[^']*bg-primary[^']*text-primary-fg[^']*'/);
    const vars = loadColors();
    expectFloor(requireHex(vars, '--primary-fg'), requireHex(vars, '--primary'), 4.5);
  });

  it('AC-G-8 fg-3 on --bg is at least 4.5', () => {
    const vars = loadColors();
    expectFloor(requireHex(vars, '--fg-3'), requireHex(vars, '--bg'), 4.5);
  });
});
