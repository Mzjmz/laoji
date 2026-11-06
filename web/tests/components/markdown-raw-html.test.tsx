// @vitest-environment jsdom
/**
 * T54-06 / AC-G-7：Markdown 与 EntryBody 拒绝原始 HTML 和脚本。
 * 详解正文与 web/e2e/security-render.spec.ts 相同。
 * 不改那条 e2e：只有 executed 为真时才 test.fail。
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { EntryBody } from '@/components/knowledge/EntryBody';
import { Markdown } from '@/components/ui/Markdown';

const MARKER = '__t47Xss';
/** 与 security-render.spec.ts 的详解正文逐字相同。 */
const E2E_BODY = [
  `说明 <script>window.${MARKER}=1;alert(1)</script> 结束`,
  '',
  `<img src="x" onerror="window.${MARKER}=1;alert(1)">`,
].join('\n');

const SCRIPT_TEXT = `<script>window.${MARKER}=1;alert(1)</script>`;
const IMG_TEXT = `<img src="x" onerror="window.${MARKER}=1;alert(1)">`;

const BLOCKED: { label: string; href: string }[] = [
  { label: 'js', href: 'javascript:alert(1)' },
  { label: 'JS', href: 'JAVASCRIPT:alert(1)' },
  { label: 'pad', href: ' javascript:alert(1)' },
  { label: 'tab', href: 'java\tscript:alert(1)' },
  { label: 'cr', href: 'java\rscript:alert(1)' },
  { label: 'nul', href: 'java\u0000script:alert(1)' },
  { label: 'line', href: 'java\u2028script:alert(1)' },
  { label: 'ent', href: 'javascript&#58;alert(1)' },
  { label: 'colon', href: 'javascript&colon;alert(1)' },
  { label: 'dec', href: '&#106;avascript:alert(1)' },
  { label: 'hex', href: '&#x6a;avascript:alert(1)' },
  { label: 'amp', href: '&amp;#106;avascript:alert(1)' },
  { label: 's', href: 'java&#115;cript:alert(1)' },
  { label: 'tabent', href: 'javas&#09;cript:alert(1)' },
  { label: 'data', href: 'data:text/html,<script>alert(1)</script>' },
  { label: 'DATA', href: 'DATA:text/html,hi' },
  { label: 'svg', href: 'data:image/svg+xml,<svg onload=alert(1)>' },
];

const LINKS = [
  ...BLOCKED.map((row) => `[${row.label}](${row.href})`),
  '[文档](https://example.com/ok)',
  '[信](mailto:a@b.com)',
].join('\n\n');

const MARKDOWN_SRC = path.resolve(__dirname, '../../src/components/ui/Markdown.tsx');
const ENTRY_SRC = path.resolve(__dirname, '../../src/components/knowledge/EntryBody.tsx');

function win(): Record<string, unknown> {
  return window as unknown as Record<string, unknown>;
}

function textPieces(root: HTMLElement): string[] {
  const out: string[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let cur = walker.nextNode();
  while (cur) {
    out.push(cur.textContent ?? '');
    cur = walker.nextNode();
  }
  return out;
}

/** 危险字样只能活在文本节点里。不能有可执行元素、on* 属性或 javascript:/data: 地址。 */
function assertNoExecutable(root: HTMLElement) {
  expect(
    root.querySelector('script, iframe, img, object, embed, svg, style, link, meta, base'),
  ).toBeNull();
  expect(root.querySelector('[onerror], [onload], [onclick], [onmouseover], [onfocus]')).toBeNull();
  for (const el of root.querySelectorAll('*')) {
    for (const attr of el.attributes) {
      expect(attr.name).not.toMatch(/^on/i);
      expect(attr.value).not.toMatch(/^\s*(javascript|data|vbscript):/i);
    }
  }
  expect(root.innerHTML).not.toMatch(/<script/i);
  expect(root.innerHTML).not.toContain('dangerouslySetInnerHTML');
  expect(win()[MARKER]).toBeUndefined();
  expect(window.alert).not.toHaveBeenCalled();
}

function assertEscapedText(root: HTMLElement, raw: string) {
  expect(textPieces(root).some((piece) => piece.includes(raw))).toBe(true);
  const escaped = raw.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  expect(root.innerHTML).toContain(escaped);
}

function assertSpanLabel(root: HTMLElement, label: string) {
  const span = [...root.querySelectorAll('span')].find((el) => el.textContent === label);
  expect(span).toBeInstanceOf(HTMLSpanElement);
  expect(span?.hasAttribute('href')).toBe(false);
  expect(span?.getAttribute('onclick')).toBeNull();
  expect([...root.querySelectorAll('a')].some((el) => el.textContent === label)).toBe(false);
}

function viewMarkdown(source: string): HTMLElement {
  return render(<Markdown source={source} />).container;
}

async function viewEntry(source: string | null | undefined, testId = 'detail-content') {
  render(<EntryBody source={source} testId={testId} />);
  return screen.findByTestId(testId);
}

beforeEach(() => {
  delete win()[MARKER];
  vi.spyOn(window, 'alert').mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Markdown 拒原始 HTML', () => {
  it('AC-G-7 源文里的 script 与 onerror 是 React 文本，不生成可执行 DOM', () => {
    const root = viewMarkdown(E2E_BODY);
    assertNoExecutable(root);
    assertEscapedText(root, SCRIPT_TEXT);
    assertEscapedText(root, IMG_TEXT);
    expect(root.textContent).toContain('<script>');
    expect(root.textContent).toContain('onerror');
    expect(root.querySelector('[onerror]')).toBeNull();
  });

  it('AC-G-7 javascript: 与 data: 链接降为 span，http 与 mailto 仍可点', () => {
    const root = viewMarkdown(LINKS);
    assertNoExecutable(root);
    for (const row of BLOCKED) assertSpanLabel(root, row.label);
    expect([...root.querySelectorAll('a')].map((el) => el.getAttribute('href'))).toEqual([
      'https://example.com/ok',
      'mailto:a@b.com',
    ]);
    expect(root.textContent).not.toContain('<script>');
    expect(root.textContent).not.toContain('onload');
  });

  it('原始 HTML 锚点和图片只留文本，不生成 a 或 img', () => {
    const raw =
      '<a href="javascript:alert(1)" onclick="alert(1)">点</a> <a href="data:text/html,x">载</a>';
    const root = viewMarkdown(raw);
    assertNoExecutable(root);
    assertEscapedText(root, raw.split(' ')[0] ?? raw);
    expect(root.querySelector('a, img')).toBeNull();
    expect(root.textContent).toContain('javascript:alert(1)');
    expect(root.textContent).toContain('data:text/html,x');
  });

  it('链接文字里的 script 与 onerror 仍是 span 里的文本', () => {
    const label = '<img src=x onerror=alert(1)>';
    const root = viewMarkdown(
      `[${label}](javascript:alert(1)) [<script>alert(2)</script>](data:text/html,1)`,
    );
    assertNoExecutable(root);
    assertSpanLabel(root, label);
    assertSpanLabel(root, '<script>alert(2)</script>');
    assertEscapedText(root, label);
    assertEscapedText(root, '<script>alert(2)</script>');
  });

  it('Markdown 与 EntryBody 不把正文写进 HTML 字符串', () => {
    for (const file of [MARKDOWN_SRC, ENTRY_SRC]) {
      const src = fs.readFileSync(file, 'utf8');
      expect(src).not.toMatch(/dangerouslySetInnerHTML/);
      expect(src).not.toMatch(/\.innerHTML\b/);
      expect(src).not.toMatch(/document\.write/);
      expect(src).not.toMatch(/insertAdjacentHTML/);
    }
  });
});

describe('EntryBody 拒原始 HTML', () => {
  it('AC-G-7 详解与预览走同一套 EntryBody，script 与 onerror 不执行', async () => {
    for (const testId of ['detail-content', 'preview']) {
      const root = await viewEntry(E2E_BODY, testId);
      assertNoExecutable(root);
      assertEscapedText(root, SCRIPT_TEXT);
      assertEscapedText(root, IMG_TEXT);
      expect(root.textContent).toContain('<script>');
      expect(root.textContent).toContain('onerror');
      cleanup();
    }
  });

  it('AC-G-7 EntryBody 把 javascript: 与 data: 链接降为 span', async () => {
    const root = await viewEntry(LINKS, 'detail-content');
    assertNoExecutable(root);
    for (const row of BLOCKED) assertSpanLabel(root, row.label);
    expect([...root.querySelectorAll('a')].map((el) => el.getAttribute('href'))).toEqual([
      'https://example.com/ok',
      'mailto:a@b.com',
    ]);
  });

  it('空正文与缺省 source 不抛错，也不留下 script', async () => {
    expect((await viewEntry('', 'detail-content')).textContent).toBe('');
    cleanup();
    expect((await viewEntry(null, 'detail-content')).textContent).toBe('');
    cleanup();
    const missing = await viewEntry(undefined, 'preview');
    expect(missing.textContent).toBe('');
    expect(missing.querySelector('script')).toBeNull();
  });
});
