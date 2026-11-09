/**
 * FU-pw-local-gate-static：扫描 web/playwright.local-*.config.ts。
 * 除 playwright.local-acc.config.ts 外必须调用 applyIsolatedGate()，
 * 且源码不含 55321–55324、3001、3002。验收配置的 testMatch 只能匹配 acc-*.spec.ts。
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const WEB = path.resolve(__dirname, '../..');
const ACC_CONFIG = 'playwright.local-acc.config.ts';
const ALLOWLIST = [ACC_CONFIG] as const;
const LOCAL_CONFIG = /^playwright\.local-.+\.config\.ts$/;
const GATE_CALL = /\bapplyIsolatedGate\s*\(/;
const BANNED_LITERAL = /(?<![0-9])(?:5532[1-4]|3001|3002)(?![0-9])/;
const ACC_SPEC = /^acc-[^/\\]*\.spec\.ts$/;

function readConfig(name: string): string {
  return fs.readFileSync(path.join(WEB, name), 'utf8');
}

function localConfigNames(): string[] {
  return fs
    .readdirSync(WEB)
    .filter((name) => LOCAL_CONFIG.test(name))
    .sort();
}

/** 隔离配置必须调用门禁，且不能写出试用端口或 3001/3002。 */
function assertIsolatedLocalConfig(name: string, text: string): void {
  if (!GATE_CALL.test(text)) {
    throw new Error(`${name} must call applyIsolatedGate()`);
  }
  const banned = BANNED_LITERAL.exec(text);
  if (banned) {
    throw new Error(`${name} contains banned literal ${banned[0]}`);
  }
}

function testMatchSpecs(text: string): string[] {
  const specs: string[] = [];
  const re =
    /\btestMatch\s*:\s*(\[[\s\S]*?\]|'(?:\\'|[^'])*'|"(?:\\"|[^"])*"|`(?:\\`|[^`])*`)/g;
  for (const match of text.matchAll(re)) {
    const raw = match[1] ?? '';
    if (raw.startsWith('[')) {
      for (const part of raw.matchAll(/'(?:\\'|[^'])*'|"(?:\\"|[^"])*"|`(?:\\`|[^`])*`/g)) {
        specs.push(part[0].slice(1, -1));
      }
    } else {
      specs.push(raw.slice(1, -1));
    }
  }
  return specs;
}

function assertAccTestMatch(name: string, text: string): void {
  const specs = testMatchSpecs(text);
  if (specs.length === 0) {
    throw new Error(`${name} testMatch must only match acc-*.spec.ts`);
  }
  for (const spec of specs) {
    if (!ACC_SPEC.test(spec)) {
      throw new Error(`${name} testMatch ${spec} is outside acc-*.spec.ts`);
    }
  }
}

describe('playwright local gate', () => {
  it('白名单只有验收配置，其余配置走隔离门禁', () => {
    expect([...ALLOWLIST]).toEqual([ACC_CONFIG]);
    const names = localConfigNames();
    expect(names).toContain(ACC_CONFIG);
    const allowed = new Set<string>(ALLOWLIST);
    expect(names.some((name) => !allowed.has(name))).toBe(true);
    for (const name of names) {
      const text = readConfig(name);
      if (allowed.has(name)) {
        assertAccTestMatch(name, text);
      } else {
        assertIsolatedLocalConfig(name, text);
      }
    }
  });

  it('没有隔离门禁的临时配置文本不能通过', () => {
    const bare = [
      "import { defineConfig } from '@playwright/test';",
      "export default defineConfig({ testDir: './e2e-local', testMatch: 'temp.spec.ts' });",
    ].join('\n');
    expect(() => assertIsolatedLocalConfig('playwright.local-temp.config.ts', bare)).toThrow(
      /applyIsolatedGate/,
    );
    const gated = `${bare}\napplyIsolatedGate();\n`;
    expect(() =>
      assertIsolatedLocalConfig('playwright.local-temp.config.ts', gated),
    ).not.toThrow();
    for (const literal of ['55321', '55322', '55323', '55324', '3001', '3002']) {
      const text = `${gated}const port = ${literal};\n`;
      expect(() => assertIsolatedLocalConfig('playwright.local-temp.config.ts', text)).toThrow(
        new RegExp(`banned literal ${literal}`),
      );
    }
    const neighbor = `${gated}const keep = 30012;\nconst app = 38105;\n`;
    expect(() =>
      assertIsolatedLocalConfig('playwright.local-temp.config.ts', neighbor),
    ).not.toThrow();
  });
});
