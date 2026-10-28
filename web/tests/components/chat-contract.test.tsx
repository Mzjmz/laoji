// @vitest-environment jsdom
/**
 * 会话契约：用 routes-messages 的 SSE 顺序和 GET /conversations/:id 喂 ChatThread / ConvList。
 * 不重复 chat-render 的 Markdown / XSS，也不重复 chat-errors 的重试与不计次。
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '@/mocks/node';
import { COPY } from '@/lib/generated/error-map';
import { t } from '@/lib/i18n';
import { nav } from '../chat-nav';
import { renderWithProviders } from './render-with-providers';
import {
  ANSWER,
  DELTA_1,
  DELTA_2,
  FIRST_SENTENCE,
  HIT_CITE,
  IDS,
  LONG_SOURCE,
  LONG_TITLE,
  OLDER_TITLE,
  PROMPT_BREAK,
  PROMPT_CITE,
  PROMPT_HIT,
  PROMPT_NO_KB,
  SSE_DATA_KEYS,
  UPSTREAM_MESSAGE,
  beforeSend,
  breakConversation,
  breakDetail,
  citeConversation,
  citeDetail,
  emptyList,
  encodeSse,
  hitConversation,
  hitDetail,
  listOf,
  noKbConversation,
  noKbDetail,
  pagedList,
  pinnedPair,
  sseCiteInvalid,
  sseHit,
  sseInterrupted,
  sseNoKb,
  titleFromFirstSentence,
  titledConversation,
  type ConvDetail,
  type Conversation,
  type ConversationPage,
  type DoneData,
  type SseEvent,
} from '../fixtures/chat-sse';

vi.mock('next/navigation', async () => {
  const m = await import('../chat-nav');
  return {
    useSearchParams: () => m.useNavSearch(),
    usePathname: () => m.nav.pathname,
    useRouter: () => ({ push: m.nav.push, replace: m.nav.replace, prefetch: () => undefined }),
  };
});

import { ChatThread } from '@/app/chat/_components/ChatThread';
import { ConvList } from '@/app/chat/_components/ConvList';

const spec = fs.readFileSync(path.resolve(__dirname, '../../../api/openapi.yaml'), 'utf8');

const EMPTY_KEYS = new Set(
  Object.keys(COPY).filter((key) => key === 'reading.empty' || key.endsWith('.empty')),
);

function schemaSlice(name: string): string {
  const token = `\n    ${name}:\n`;
  const start = spec.indexOf(token);
  if (start < 0) throw new Error(`openapi 缺少 ${name}`);
  const rest = spec.slice(start + token.length);
  const next = rest.search(/\n    [A-Z]/);
  return rest.slice(0, next < 0 ? rest.length : next);
}

function requiredKeys(block: string): string[] {
  const found = block.match(/required:\s*\[([\s\S]*?)\]/);
  if (!found?.[1]) throw new Error('openapi 缺少 required');
  return found[1]
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
}

function propertyKeys(block: string): string[] {
  return [...block.matchAll(/^ {8}([a-z0-9_]+):/gm)].map((found) => found[1] ?? '');
}

function opSlice(id: string, next: string): string {
  const start = spec.indexOf(`operationId: ${id}`);
  const end = spec.indexOf(`operationId: ${next}`, start + 1);
  return spec.slice(start, end);
}

function propKeysAt(block: string): string[] {
  const at = block.indexOf('properties:');
  if (at < 0) throw new Error('openapi 缺少 properties');
  const lineStart = block.lastIndexOf('\n', at) + 1;
  const indent = at - lineStart;
  const body = block.slice(at);
  const re = new RegExp(`^ {${indent + 2}}([a-z_]+):`, 'gm');
  return [...body.matchAll(re)].map((found) => found[1] ?? '');
}

function sseKeysFromSpec(): Record<string, string[]> {
  const at = spec.indexOf('operationId: sendMessage');
  const block = spec.slice(Math.max(0, at - 2500), at + 'operationId: sendMessage'.length);
  const out: Record<string, string[]> = {};
  for (const found of block.matchAll(/`event: ([a-z]+)` \{([^}]+)\}/g)) {
    const name = found[1];
    if (!name) continue;
    out[name] = (found[2] ?? '')
      .split(',')
      .map((part) => part.trim().replace(/\[\]$/, ''))
      .filter(Boolean);
  }
  return out;
}

function doneData(events: SseEvent[]): DoneData {
  const found = events.find((event) => event.event === 'done');
  if (!found || found.event !== 'done') throw new Error('缺少 done');
  return found.data;
}

function arm(opts: {
  list: ConversationPage;
  detail?: ConvDetail;
  after?: ConvDetail;
  sse?: SseEvent[];
  pages?: { first: ConversationPage; rest: ConversationPage };
}) {
  let sent = false;
  const detailBody = () => (sent && opts.after ? opts.after : opts.detail);
  server.use(
    http.get('*/api/v1/conversations', ({ request }) => {
      const url = new URL(request.url);
      if (url.pathname.replace(/\/$/, '').endsWith('/conversations') === false) {
        const body = detailBody();
        return body ? HttpResponse.json(body) : new HttpResponse(null, { status: 404 });
      }
      if (opts.pages && url.searchParams.get('cursor')) return HttpResponse.json(opts.pages.rest);
      return HttpResponse.json(opts.pages ? opts.pages.first : opts.list);
    }),
    http.get('*/api/v1/conversations/:conversationId', () => {
      const body = detailBody();
      return body ? HttpResponse.json(body) : new HttpResponse(null, { status: 404 });
    }),
    http.post('*/api/v1/conversations/:conversationId/messages', () => {
      sent = true;
      return new HttpResponse(encodeSse(opts.sse ?? []), {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      });
    }),
  );
}

function renderThread(id: string) {
  nav.pathname = '/chat';
  nav.reset(`c=${id}`);
  return renderWithProviders(<ChatThread />);
}

function renderListAndThread(id: string) {
  nav.pathname = '/chat';
  nav.reset(`c=${id}`);
  return renderWithProviders(
    <>
      <ConvList type="chat" createLabel="+ 新建对话" onCreate={() => undefined} />
      <ChatThread />
    </>,
  );
}

async function topTodayTitle(): Promise<string> {
  const section = (await screen.findByRole('heading', { name: '今天' })).closest('section');
  if (!section) throw new Error('缺少今天');
  return within(section).getAllByRole('button')[0]?.textContent ?? '';
}

async function send(text: string) {
  fireEvent.change(screen.getByTestId('composer'), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: '发送' }));
  await waitFor(() => {
    expect(document.querySelector('article[data-role="assistant"]')).toBeTruthy();
  });
}

function assistant(): HTMLElement {
  const node = document.querySelector('article[data-role="assistant"]');
  if (!(node instanceof HTMLElement)) throw new Error('缺少助手气泡');
  return node;
}

beforeEach(() => {
  nav.pathname = '/chat';
  nav.reset();
  nav.push.mockClear();
  nav.replace.mockClear();
});
afterEach(() => cleanup());

describe('openapi 字段与 routes-messages 顺序', () => {
  it('夹具键与 openapi 一致，SSE 顺序对齐服务端', () => {
    const messageKeys = requiredKeys(schemaSlice('Message'));
    const conversationKeys = requiredKeys(schemaSlice('Conversation'));
    const scopeKeys = requiredKeys(schemaSlice('Scope'));
    expect(propertyKeys(schemaSlice('Citation')).sort()).toEqual(Object.keys(HIT_CITE).sort());
    expect(messageKeys.sort()).toEqual(Object.keys(hitDetail().messages?.[1] ?? {}).sort());
    expect(conversationKeys.sort()).toEqual(Object.keys(hitConversation()).sort());
    expect(scopeKeys.sort()).toEqual(Object.keys(hitConversation().space_scope).sort());
    expect([...conversationKeys, 'messages'].sort()).toEqual(Object.keys(hitDetail()).sort());
    expect(propKeysAt(opSlice('listConversations', 'createConversation')).sort()).toEqual(
      Object.keys(emptyList()).sort(),
    );
    expect(propKeysAt(opSlice('getConversation', 'updateConversation'))).toEqual(['messages']);

    const fromSpec = sseKeysFromSpec();
    expect(Object.keys(fromSpec).sort()).toEqual(Object.keys(SSE_DATA_KEYS).sort());
    for (const name of Object.keys(SSE_DATA_KEYS) as (keyof typeof SSE_DATA_KEYS)[]) {
      expect([...(fromSpec[name] ?? [])].sort()).toEqual([...SSE_DATA_KEYS[name]].sort());
    }
    for (const event of [...sseHit, ...sseNoKb, ...sseCiteInvalid, ...sseInterrupted]) {
      expect(Object.keys(event.data).sort()).toEqual([...SSE_DATA_KEYS[event.event]].sort());
    }

    expect(sseHit.map((event) => event.event)).toEqual(['delta', 'delta', 'citations', 'done']);
    expect(sseNoKb.map((event) => event.event)).toEqual(['delta', 'delta', 'done']);
    expect(sseCiteInvalid.map((event) => event.event)).toEqual(['delta', 'delta', 'done']);
    expect(sseInterrupted.map((event) => event.event)).toEqual(['delta', 'error']);
    expect(JSON.stringify(sseCiteInvalid)).not.toContain('cite_invalid');
    expect(JSON.stringify(citeDetail())).not.toContain('cite_invalid');
    expect(doneData(sseHit)).toMatchObject({
      no_kb_hit: false,
      warn80: false,
      quota_remaining: 49,
    });
    expect(doneData(sseNoKb).no_kb_hit).toBe(true);
    expect(doneData(sseCiteInvalid).no_kb_hit).toBe(true);
    expect(sseInterrupted[1]).toMatchObject({
      event: 'error',
      data: { code: 'AI_UPSTREAM_ERROR', message: UPSTREAM_MESSAGE },
    });
    expect(encodeSse(sseHit)).toContain('event: citations\n');
    expect(encodeSse(sseNoKb)).not.toContain('event: citations\n');
    expect(titleFromFirstSentence(FIRST_SENTENCE)).toBe(FIRST_SENTENCE);
    expect(titleFromFirstSentence(LONG_SOURCE)).toBe(LONG_TITLE);
    expect([...LONG_TITLE]).toHaveLength(30);
    expect(LONG_TITLE.endsWith('乙')).toBe(true);
    expect(LONG_TITLE.includes('丙')).toBe(false);
    const face = '😀';
    expect(titleFromFirstSentence(`${'甲'.repeat(29)}${face}丙`)).toBe(`${'甲'.repeat(29)}${face}`);
    expect(pagedList(hitConversation()).first.next_cursor).toBeTruthy();
    expect(emptyList().next_cursor).toBeNull();
  });
});

describe('ChatThread 吃 SSE 与会话详情', () => {
  async function play(conv: Conversation, after: ConvDetail, events: SseEvent[], prompt: string) {
    arm({
      list: listOf(conv),
      detail: beforeSend(conv),
      after,
      sse: events,
    });
    renderThread(conv.id);
    await screen.findByRole('heading', { level: 1, name: conv.title ?? '' });
    await send(prompt);
    return assistant();
  }

  it('AC-08-2 done.no_kb_hit 显示 qa.no_kb 与 qa.non_kb_tag', async () => {
    expect(doneData(sseNoKb)).toMatchObject({ no_kb_hit: true, quota_remaining: 49 });
    const bubble = await play(noKbConversation(), noKbDetail(), sseNoKb, PROMPT_NO_KB);
    expect(bubble.querySelector('[data-copy-key="qa.no_kb"]')?.textContent).toBe(t('qa.no_kb'));
    expect(bubble.querySelector('[data-copy-key="qa.non_kb_tag"]')?.textContent).toBe(
      t('qa.non_kb_tag'),
    );
    expect(bubble.getAttribute('data-status')).toBe('ok');
  });

  it('AC-10-2 命中时 citations 渲染 [n]', async () => {
    expect(doneData(sseHit).no_kb_hit).toBe(false);
    const bubble = await play(hitConversation(), hitDetail(), sseHit, PROMPT_HIT);
    const card = bubble.querySelector('a[data-cite-card="1"]');
    expect(card?.textContent).toContain('[1]');
    expect(card?.textContent).toContain(HIT_CITE.title);
    expect(card?.getAttribute('href')).toBe(`/knowledge/entries/${IDS.entry}`);
    expect(bubble.textContent).toContain(ANSWER);
    expect(bubble.querySelector('[data-copy-key="qa.non_kb_tag"]')).toBeNull();
  });

  it('AC-08-9 cite_invalid 不展示引用，降级为 qa.non_kb_tag', async () => {
    expect(sseCiteInvalid.map((event) => event.event)).not.toContain('citations');
    expect(doneData(sseCiteInvalid).no_kb_hit).toBe(true);
    const bubble = await play(citeConversation(), citeDetail(), sseCiteInvalid, PROMPT_CITE);
    expect(bubble.getAttribute('data-status')).toBe('ok');
    expect(bubble.querySelector('[data-copy-key="qa.non_kb_tag"]')?.textContent).toBe(
      t('qa.non_kb_tag'),
    );
    expect(bubble.querySelector('[data-cite-card]')).toBeNull();
    expect(bubble.querySelector('[data-cite]')).toBeNull();
    expect(bubble.textContent).not.toContain('cite_invalid');
  });

  it('AC-08-4 中断契约显示 interrupted 与 qa.interrupted', async () => {
    const bubble = await play(breakConversation(), breakDetail(), sseInterrupted, PROMPT_BREAK);
    expect(bubble.getAttribute('data-status')).toBe('interrupted');
    expect(bubble.querySelector('[data-copy-key="qa.interrupted"]')?.textContent).toBe(
      t('qa.interrupted'),
    );
    expect(bubble.textContent).toContain(DELTA_1);
    expect(bubble.textContent).not.toContain(DELTA_2);
  });
});

describe('ConvList 标题与空列表', () => {
  it('AC-10-1 首句标题显示在主区并置顶', async () => {
    const newer = titledConversation(IDS.convNew, FIRST_SENTENCE, 15);
    const older = titledConversation(IDS.convOld, OLDER_TITLE, 9);
    arm({
      list: pinnedPair(newer, older),
      detail: beforeSend(newer),
    });
    renderListAndThread(newer.id);
    expect(await screen.findByRole('heading', { level: 1, name: FIRST_SENTENCE })).toBeTruthy();
    expect(await topTodayTitle()).toBe(FIRST_SENTENCE);
    expect(await screen.findByRole('button', { name: OLDER_TITLE })).toBeTruthy();
  });

  it('AC-10-1 标题失败时主区和列表显示前 30 个码点', async () => {
    const newer = titledConversation(IDS.convLong, LONG_TITLE, 15);
    const older = titledConversation(IDS.convOld, FIRST_SENTENCE, 9);
    arm({
      list: pinnedPair(newer, older),
      detail: beforeSend(newer),
    });
    renderListAndThread(newer.id);
    const heading = await screen.findByRole('heading', { level: 1, name: LONG_TITLE });
    expect(heading.textContent).toBe(LONG_TITLE);
    expect(heading.textContent).not.toBe(LONG_SOURCE);
    expect([...LONG_TITLE]).toHaveLength(30);
    expect(await topTodayTitle()).toBe(LONG_TITLE);
  });

  it('分页第一页只渲染本页 items', async () => {
    const item = titledConversation(IDS.convNew, FIRST_SENTENCE, 15);
    const pages = pagedList(item);
    arm({ list: pages.first, pages });
    renderWithProviders(
      <ConvList type="chat" createLabel="+ 新建对话" onCreate={() => undefined} />,
    );
    expect(await screen.findByRole('button', { name: FIRST_SENTENCE })).toBeTruthy();
    expect(pages.first.next_cursor).toBeTruthy();
    expect(pages.rest.items).toEqual([]);
    expect(pages.rest.next_cursor).toBeNull();
  });

  it('AC-11-3: 空列表与空分页页显示 reading.empty', async () => {
    arm({ list: emptyList(), pages: { first: emptyList(), rest: emptyList() } });
    renderWithProviders(
      <ConvList type="reading" createLabel="+ 新建读书会话" onCreate={() => undefined} />,
    );
    const root = await screen.findByTestId('conv-list');
    expect(root.querySelector('button')).toBeTruthy();
    await waitFor(() => {
      const key = root.querySelector('[data-copy-key]')?.getAttribute('data-copy-key') ?? '';
      expect(EMPTY_KEYS.has(key)).toBe(true);
    });
    expect(root.querySelector('[data-copy-key="reading.empty"]')?.textContent).toBe(
      t('reading.empty'),
    );
  });
});
