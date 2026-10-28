// @vitest-environment jsdom
/** P05 详解 Markdown：标题/列表/代码、AC-G-7 XSS、空正文、编辑预览与详情一致。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '@/mocks/node';
import { knowledgeHandlers, mockKnowledge } from '@/mocks/fe-b-knowledge';
import { renderWithProviders } from './render-with-providers';

const push = vi.fn();
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/knowledge',
  useRouter: () => ({ push, replace: vi.fn() }),
}));
import { EntryDetail } from '@/app/knowledge/entries/_components/EntryDetail';
import { EntryEditor } from '@/app/knowledge/entries/_components/EntryEditor';

const ME = { id: 'u1', email: 'a@b.com', onboarded: true, target_roles: ['data_dev'] };
const BODY = [
  '# 维度设计',
  '',
  '## 两种模型',
  '',
  '- 星型',
  '- 雪花',
  '',
  '1. 先定粒度',
  '2. 再定事实',
  '',
  '```',
  'select 1',
  '```',
  '',
  '见 [文档](https://example.com/dim)',
].join('\n');
const XSS = [
  '说明 <script>alert(1)</script> 结束',
  '',
  '<img src=x onerror=alert(1)>',
  '',
  '[点我](javascript:alert(1))',
  '',
  '[文档](https://example.com/ok)',
  '',
  '```',
  '<script>alert(2)</script>',
  '```',
].join('\n');

let entryId = '';
const entry = () => mockKnowledge.state.entries.find((e) => e.id === entryId)!;

beforeEach(() => {
  server.use(...knowledgeHandlers, http.get('*/api/v1/me', () => HttpResponse.json(ME)));
  mockKnowledge.reset();
  localStorage.clear();
  entryId = mockKnowledge.state.entries[0]!.id!;
});
afterEach(() => cleanup());

function setContent(source: string | undefined) {
  entry().content_md = source;
}

function marks(root: HTMLElement) {
  return {
    h1: [...root.querySelectorAll('h1')].map((el) => el.textContent),
    h2: [...root.querySelectorAll('h2')].map((el) => el.textContent),
    ul: [...root.querySelectorAll('ul li')].map((el) => el.textContent),
    ol: [...root.querySelectorAll('ol li')].map((el) => el.textContent),
    code: [...root.querySelectorAll('pre code')].map((el) => el.textContent),
    href: [...root.querySelectorAll('a')].map((el) => el.getAttribute('href')),
  };
}

function assertSafe(root: HTMLElement) {
  expect(root.querySelector('script, iframe, img, object, embed, svg')).toBeNull();
  expect(root.querySelector('[onerror], [onload], [onclick], [onmouseover]')).toBeNull();
  expect(root.innerHTML).not.toMatch(/<script/i);
  expect(root.innerHTML).not.toMatch(/javascript:/i);
  const links = [...root.querySelectorAll('a')];
  expect(links).toHaveLength(1);
  expect(links[0]?.getAttribute('href')).toBe('https://example.com/ok');
  expect(root.textContent).toContain('<script>alert(1)</script>');
  expect(root.textContent).toContain('onerror=alert(1)');
  expect(root.textContent).toContain('点我');
  expect(root.querySelector('pre code')?.textContent).toContain('<script>alert(2)</script>');
}

describe('P05 详解 Markdown', () => {
  it('P05 详解把标题、列表和代码块渲染成 Markdown', async () => {
    setContent(BODY);
    renderWithProviders(<EntryDetail entryId={entryId} />);
    const root = await screen.findByTestId('detail-content');
    expect(root.querySelector('h1')?.textContent).toBe('维度设计');
    expect(root.querySelector('h2')?.textContent).toBe('两种模型');
    expect([...root.querySelectorAll('ul li')].map((li) => li.textContent)).toEqual(['星型', '雪花']);
    expect([...root.querySelectorAll('ol li')].map((li) => li.textContent)).toEqual([
      '先定粒度',
      '再定事实',
    ]);
    expect(root.querySelector('pre code')?.textContent).toBe('select 1');
    expect(root.querySelector('a')?.getAttribute('href')).toBe('https://example.com/dim');
    expect(root.textContent).not.toContain('# 维度设计');
    expect(root.textContent).not.toContain('```');
  });

  it('AC-G-7 P05 详解与编辑预览里的 script、onerror 与 javascript: 不进入 DOM', async () => {
    setContent(XSS);
    renderWithProviders(<EntryDetail entryId={entryId} />);
    assertSafe(await screen.findByTestId('detail-content'));
    cleanup();
    renderWithProviders(<EntryEditor entryId={entryId} />);
    fireEvent.click(await screen.findByRole('button', { name: '预览' }));
    assertSafe(await screen.findByTestId('preview'));
  });

  it('P05 空详解与缺省 content_md 不抛错', async () => {
    setContent('');
    renderWithProviders(<EntryDetail entryId={entryId} />);
    expect((await screen.findByTestId('detail-content')).textContent).toBe('');
    cleanup();

    setContent(undefined);
    renderWithProviders(<EntryDetail entryId={entryId} />);
    expect(await screen.findByTestId('detail-content')).toBeTruthy();
    cleanup();

    setContent('');
    renderWithProviders(<EntryEditor entryId={entryId} />);
    fireEvent.click(await screen.findByRole('button', { name: '预览' }));
    expect((await screen.findByTestId('preview')).textContent).toBe('');
  });

  it('P05 编辑预览与详情详解渲染一致', async () => {
    setContent(BODY);
    renderWithProviders(<EntryDetail entryId={entryId} />);
    const detail = marks(await screen.findByTestId('detail-content'));
    cleanup();
    renderWithProviders(<EntryEditor entryId={entryId} />);
    fireEvent.click(await screen.findByRole('button', { name: '预览' }));
    const preview = marks(await screen.findByTestId('preview'));
    expect(preview).toEqual(detail);
    expect(detail.h1).toEqual(['维度设计']);
    expect(detail.h2).toEqual(['两种模型']);
    expect(detail.ul).toEqual(['星型', '雪花']);
    expect(detail.ol).toEqual(['先定粒度', '再定事实']);
    expect(detail.code).toEqual(['select 1']);
    expect(detail.href).toEqual(['https://example.com/dim']);
  });
});
