// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { Markdown } from '@/components/ui/Markdown';

function view(source: string) {
  return render(<Markdown source={source} />).container;
}

function assertNoActiveHtml(container: HTMLElement) {
  expect(container.querySelector('script, iframe, img, object, embed, svg')).toBeNull();
  expect(container.querySelector('[onerror], [onload], [onclick], [onmouseover]')).toBeNull();
  expect(container.innerHTML).not.toMatch(/dangerouslySetInnerHTML/);
  for (const a of container.querySelectorAll('a')) {
    expect(a.getAttribute('href') ?? '').toMatch(/^(https?:\/\/|mailto:)/i);
  }
}

describe('Markdown', () => {
  it('script 标签只当文本，不生成 script 元素', () => {
    const c = view('说明 <script>alert(1)</script> 结束');
    assertNoActiveHtml(c);
    expect(c.textContent).toContain('<script>alert(1)</script>');
  });

  it('onerror 图片不生成 img，也没有 onerror 属性', () => {
    const c = view('<img src=x onerror=alert(1)>');
    assertNoActiveHtml(c);
    expect(c.textContent).toContain('onerror=alert(1)');
  });

  it('javascript: 链接不会变成 href', () => {
    const c = view('[点我](javascript:alert(1))');
    assertNoActiveHtml(c);
    expect(c.querySelector('a')).toBeNull();
    expect(c.textContent).toContain('点我');
  });

  it('拦大小写、空白、实体和 data: 链接', () => {
    const hrefs = [
      'JAVASCRIPT:alert(1)',
      ' javascript:alert(1)',
      'java\tscript:alert(1)',
      'javascript&#58;alert(1)',
      'java&#115;cript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'vbscript:msgbox(1)',
    ];
    for (const href of hrefs) {
      const c = view(`[x](${href})`);
      assertNoActiveHtml(c);
      expect(c.querySelector('a')).toBeNull();
    }
  });

  it('http、https、mailto 可以点', () => {
    const c = view(
      '看 [文档](https://example.com/a) 和 [信](mailto:a@b.com) 以及 [站](http://example.com)',
    );
    expect([...c.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual([
      'https://example.com/a',
      'mailto:a@b.com',
      'http://example.com',
    ]);
    expect(c.querySelector('a[href^="https:"]')?.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it('标题、加粗和代码块里的 script 仍是文本', () => {
    const c = view('# 标题\n\n**粗**\n\n```\n<script>alert(1)</script>\n```');
    expect(c.querySelector('h1')?.textContent).toBe('标题');
    expect(c.querySelector('strong')?.textContent).toBe('粗');
    expect(c.querySelector('script')).toBeNull();
    expect(c.querySelector('pre code')?.textContent).toContain('<script>alert(1)</script>');
  });

  it('Markdown 图片不生成 img', () => {
    const c = view('![说明](javascript:alert(1))');
    assertNoActiveHtml(c);
    expect(c.textContent).toContain('说明');
  });
});
