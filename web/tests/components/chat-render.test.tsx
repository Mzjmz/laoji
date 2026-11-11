// @vitest-environment jsdom
/**
 * Q6-12 对话回合的回答渲染。只测聊天气泡（Bubbles / useTurn）。
 * 通用 Markdown 组件由 Q5-03 覆盖，这里不导入它。
 * 不重复 chat-api、chat-p12、chat-narrow、reading-p13、reading-narrow 已有断言。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { Message } from '@/lib/chat/api';
import { server } from '@/mocks/node';
import { renderWithProviders } from './render-with-providers';

vi.mock('next/navigation', async () => {
  const m = await import('../chat-nav');
  return {
    useSearchParams: () => m.useNavSearch(),
    usePathname: () => m.nav.pathname,
    useRouter: () => ({ push: m.nav.push, replace: m.nav.replace, prefetch: () => undefined }),
  };
});

import { Bubbles, useTurn } from '@/app/chat/_components/turn';

const CODE = ['先看代码。', '', '```ts', 'const n = 1;', '```', ''].join('\n');
const TABLE = ['| 列A | 列B |', '| --- | --- |', '| 甲 | 乙 |'].join('\n');
const LINK = '见 [文档](https://example.com/doc)。';

/** 回答正文里的危险载荷。必须留在文本里，不能变成可执行节点或危险 href。 */
const XSS: { name: string; source: string; text: string }[] = [
  {
    name: 'script',
    source: '说明 <script>alert(1)</script> 结束',
    text: '<script>alert(1)</script>',
  },
  { name: 'img-onerror', source: '<img src=x onerror=alert(1)>', text: 'onerror=alert(1)' },
  { name: 'svg-onload', source: '<svg onload=alert(1)></svg>', text: 'onload=alert(1)' },
  { name: 'iframe', source: '<iframe src="javascript:alert(1)"></iframe>', text: '<iframe' },
  {
    name: 'anchor-onclick',
    source: '<a href="javascript:alert(1)" onclick="alert(1)">点</a>',
    text: 'javascript:alert(1)',
  },
  { name: 'javascript-link', source: '[点我](javascript:alert(1))', text: 'javascript:alert(1)' },
  { name: 'javascript-case', source: '[x](JAVASCRIPT:alert(1))', text: 'JAVASCRIPT:alert(1)' },
  { name: 'javascript-space', source: '[x]( javascript:alert(1))', text: 'javascript:alert(1)' },
  {
    name: 'javascript-entity',
    source: '[x](javascript&#58;alert(1))',
    text: 'javascript&#58;alert(1)',
  },
  {
    name: 'data-url',
    source: '[x](data:text/html,<script>alert(1)</script>)',
    text: 'data:text/html',
  },
  { name: 'vbscript', source: '[x](vbscript:msgbox(1))', text: 'vbscript:msgbox(1)' },
  { name: 'md-image', source: '![图](javascript:alert(1))', text: 'javascript:alert(1)' },
  {
    name: 'fence-script',
    source: '```\n<script>alert(1)</script>\n```',
    text: '<script>alert(1)</script>',
  },
  { name: 'cite-javascript', source: '见 [99](javascript:alert(1))', text: 'javascript:alert(1)' },
];

const PARTIAL = [
  '```ts\nconst n = ',
  '"未闭合',
  '\n\n| 列A | 列',
  '\n见 [文档](https://exa',
  '\n<script>alert(1)',
];

let closeStream: (() => void) | null = null;

function assistant(content: string, extra?: Partial<Message>): Message {
  return {
    id: '30000000-0000-4000-8000-000000000001',
    role: 'assistant',
    content,
    status: 'ok',
    citations: [],
    no_kb_hit: false,
    card_type: null,
    card_payload: null,
    feedback: null,
    created_at: '2026-10-24T00:00:00.000Z',
    ...extra,
  };
}

function renderAnswer(content: string, extra?: Partial<Message>) {
  return render(
    <Bubbles
      messages={[assistant(content, extra)]}
      live=""
      busy={false}
      onRetry={() => undefined}
      onFeedback={() => undefined}
    />,
  );
}

function bubble(): HTMLElement {
  const article = document.querySelector('article[data-role="assistant"]');
  if (!article) throw new Error('missing assistant bubble');
  const box = article.children[1];
  if (!(box instanceof HTMLElement)) throw new Error('missing bubble body');
  return box;
}

/** 文本可以含危险字样。不能生成可执行元素或 on* 属性。链接只允许 https:// 或引用路径。 */
function assertEscaped(root: HTMLElement) {
  // 赞踩图标是控件，不在用户原文里。扫正文时拿掉，避免把控件 SVG 当成注入。
  const probe = root.cloneNode(true) as HTMLElement;
  probe.querySelectorAll('[data-feedback]').forEach((node) => node.remove());
  expect(probe.querySelector('script, iframe, object, embed, svg, img')).toBeNull();
  expect(
    probe.querySelector('[onerror], [onload], [onclick], [onmouseover], [onfocus]'),
  ).toBeNull();
  for (const el of probe.querySelectorAll('*')) {
    for (const attr of el.attributes) {
      expect(attr.name).not.toMatch(/^on/i);
      expect(attr.value).not.toMatch(/^\s*javascript:/i);
      expect(attr.value).not.toMatch(/^\s*vbscript:/i);
      expect(attr.value).not.toMatch(/^\s*data:/i);
    }
  }
  for (const a of probe.querySelectorAll('a')) {
    const href = a.getAttribute('href') ?? '';
    expect(href.startsWith('https://') || href.startsWith('/knowledge/entries/')).toBe(true);
  }
}

function LiveTurn() {
  const turn = useTurn(() => undefined);
  return (
    <div>
      <button type="button" onClick={() => turn.send('c-stream', '半成品')}>
        开始流式
      </button>
      <button type="button" onClick={() => turn.stop()}>
        停止流式
      </button>
      <Bubbles
        messages={[]}
        live={turn.live}
        busy={turn.busy}
        onRetry={() => undefined}
        onFeedback={() => undefined}
      />
    </div>
  );
}

function armPartialStream() {
  const enc = new TextEncoder();
  server.use(
    http.post('*/api/v1/conversations/:conversationId/messages', () => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const text of PARTIAL) {
            controller.enqueue(enc.encode(`event: delta\ndata: ${JSON.stringify({ text })}\n\n`));
          }
          closeStream = () => {
            try {
              controller.close();
            } catch {
              /* already closed */
            }
          };
        },
      });
      return new HttpResponse(body, { headers: { 'Content-Type': 'text/event-stream' } });
    }),
  );
}

afterEach(() => {
  closeStream?.();
  closeStream = null;
  cleanup();
});

describe('对话回合渲染（AC-08-6、AC-08-9）', () => {
  it('AC-08-6 回答里的代码块渲染成代码块', () => {
    renderAnswer(CODE);
    const code = bubble().querySelector('pre code');
    expect(code).toBeTruthy();
    expect(code?.textContent).toContain('const n = 1');
    expect(bubble().querySelector('script')).toBeNull();
  });

  it('AC-08-6 回答里的表格渲染成表格', () => {
    renderAnswer(TABLE);
    const table = bubble().querySelector('table');
    expect(table).toBeTruthy();
    expect(table?.textContent).toContain('列A');
    expect(table?.textContent).toContain('列B');
    expect(table?.textContent).toContain('甲');
    expect(table?.textContent).toContain('乙');
  });

  it('AC-08-6 回答里的链接渲染成链接', () => {
    renderAnswer(`${LINK}旧档 [旧档](http://example.com/old)。`);
    const box = bubble();
    const a = [...box.querySelectorAll('a')].find((el) => el.textContent === '文档');
    expect(a?.getAttribute('href')).toBe('https://example.com/doc');
    expect(a?.getAttribute('rel')).toBe('noopener noreferrer');
    expect(a?.getAttribute('target')).toBe('_blank');
    expect(box.textContent).toContain('http://example.com/old');
    expect(
      [...box.querySelectorAll('a')].some((el) =>
        (el.getAttribute('href') ?? '').startsWith('http://'),
      ),
    ).toBe(false);
    expect([...box.querySelectorAll('a')].some((el) => el.textContent === '旧档')).toBe(false);
  });

  it('代码块里的 script 只作为 code 文本，表格单元格里的 img 是转义文本', () => {
    renderAnswer(
      [
        '```',
        '<script>alert(1)</script>',
        '```',
        '',
        '| 列 | 值 |',
        '| --- | --- |',
        '| <img src=x onerror=alert(1)> | 乙 |',
      ].join('\n'),
    );
    const box = bubble();
    const code = box.querySelector('pre code');
    expect(code?.textContent).toContain('<script>alert(1)</script>');
    expect(code?.innerHTML).toContain('&lt;script&gt;');
    expect(code?.querySelector('script')).toBeNull();
    expect(box.querySelector('script')).toBeNull();
    const cell = box.querySelector('td');
    expect(cell?.textContent).toContain('<img src=x onerror=alert(1)>');
    expect(cell?.innerHTML).toContain('&lt;img');
    expect(cell?.innerHTML).not.toMatch(/<img/i);
    expect(cell?.querySelector('img')).toBeNull();
    expect(box.querySelector('img')).toBeNull();
    expect(cell?.querySelector('[onerror]')).toBeNull();
  });

  it('代码块里的引用和 https 链接保持为 code 文本', () => {
    renderAnswer(['```', '[1]', '[x](https://a.b)', '```'].join('\n'), {
      citations: [
        {
          entry_id: '10000000-0000-4000-8000-000000000001',
          title: '条目一',
          snippet: '片段一',
        },
      ],
    });
    const code = bubble().querySelector('pre code');
    expect(code?.textContent).toContain('[1]');
    expect(code?.textContent).toContain('[x](https://a.b)');
    expect(code?.querySelector('a')).toBeNull();
  });

  it('AC-08-6 回答里的 javascript: 链接和 HTML 标签不执行', () => {
    expect(XSS.length).toBeGreaterThanOrEqual(8);
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => undefined);
    try {
      for (const sample of XSS) {
        cleanup();
        renderAnswer(sample.source);
        const box = bubble();
        assertEscaped(box);
        expect(box.textContent).toContain(sample.text);
        expect(alertSpy).not.toHaveBeenCalled();
      }
      cleanup();
      renderAnswer('依据 [1] 与 <script>alert(1)</script>', {
        citations: [
          {
            entry_id: '10000000-0000-4000-8000-000000000001',
            title: '条目一',
            snippet: '片段一',
          },
        ],
      });
      const cited = bubble();
      assertEscaped(cited);
      expect(cited.querySelector('a[data-cite="1"]')?.getAttribute('href')).toBe(
        '/knowledge/entries/10000000-0000-4000-8000-000000000001',
      );
      expect(cited.textContent).toContain('<script>alert(1)</script>');
      expect(cited.querySelector('script')).toBeNull();
      expect(alertSpy).not.toHaveBeenCalled();
    } finally {
      alertSpy.mockRestore();
    }
  });

  it('AC-08-9 越界引用 [99] 不是可点击链接', () => {
    renderAnswer('正文提到 [1]，越界是 [99]。', {
      citations: [
        {
          entry_id: '10000000-0000-4000-8000-000000000001',
          title: '条目一',
          snippet: '片段一',
        },
        {
          entry_id: '10000000-0000-4000-8000-000000000002',
          title: '条目二',
          snippet: '片段二',
        },
      ],
    });
    const box = bubble();
    expect(box.textContent).toContain('[99]');
    expect(box.querySelector('a[data-cite="99"]')).toBeNull();
    const linked = [...box.querySelectorAll('a')].some((a) =>
      (a.textContent ?? '').includes('[99]'),
    );
    expect(linked).toBe(false);
  });

  it('半成品代码、表格和链接渲染不抛错', () => {
    const samples = [
      { source: '```ts\nconst n = ', text: 'const n = ', script: false },
      { source: '"未闭合', text: '"未闭合', script: false },
      { source: '| 列A | 列', text: '| 列A | 列', script: false },
      { source: '见 [文档](https://exa', text: '[文档](https://exa', script: false },
      { source: '<script>alert(1)', text: '<script>alert(1)', script: true },
    ];
    for (const sample of samples) {
      cleanup();
      expect(() => renderAnswer(sample.source)).not.toThrow();
      const box = bubble();
      expect(box.textContent).toContain(sample.text);
      expect(box.querySelector('script, iframe, img')).toBeNull();
      if (sample.script) expect(box.innerHTML).toContain('&lt;script&gt;');
    }
  });

  it('AC-08-6 流式半成品 Markdown 渲染不报错', async () => {
    armPartialStream();
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => undefined);
    try {
      renderWithProviders(<LiveTurn />);
      fireEvent.click(screen.getByRole('button', { name: '开始流式' }));
      const live = await screen.findByTestId('organizing');
      await waitFor(() => expect(live.textContent).toContain('const n = '));
      expect(live.textContent).toContain('"未闭合');
      expect(live.textContent).toContain('| 列A | 列');
      expect(live.textContent).toContain('[文档](https://exa');
      expect(live.textContent).toContain('<script>alert(1)');
      expect(live.querySelector('script, iframe, object, embed, svg')).toBeNull();
      expect(live.querySelector('[onerror], [onload], [onclick], [onmouseover]')).toBeNull();
      for (const a of live.querySelectorAll('a')) {
        expect(a.getAttribute('href') ?? '').toMatch(/^(https?:\/\/|mailto:)/i);
      }
      expect(alertSpy).not.toHaveBeenCalled();
      expect(live.getAttribute('aria-live')).toBe('polite');
      closeStream?.();
      fireEvent.click(screen.getByRole('button', { name: '停止流式' }));
      await waitFor(() => expect(screen.queryByTestId('organizing')).toBeNull());
    } finally {
      alertSpy.mockRestore();
    }
  });

  it('流式回复区是 polite 的 live region', async () => {
    armPartialStream();
    renderWithProviders(<LiveTurn />);
    fireEvent.click(screen.getByRole('button', { name: '开始流式' }));
    const live = await screen.findByTestId('organizing');
    expect(live.getAttribute('role')).toBe('status');
    expect(live.getAttribute('aria-live')).toBe('polite');
    await waitFor(() => expect(live.textContent).toContain('const n = '));
    closeStream?.();
    fireEvent.click(screen.getByRole('button', { name: '停止流式' }));
    await waitFor(() => expect(screen.queryByTestId('organizing')).toBeNull());
  });
});
