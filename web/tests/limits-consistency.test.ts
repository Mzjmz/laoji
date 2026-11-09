// @vitest-environment jsdom
/**
 * Q7-11 前后端长度一致。一行一个字段：空间名、分类名、条目标题、F05 要点、昵称。
 *
 * 后端计数规则（validate.ts 的 str / strArray）：`[...s].length`，Unicode 码点。
 * 不是 UTF-16 码元（`s.length`），也不是字素簇（Intl.Segmenter grapheme）。
 * 家庭表情 👨‍👩‍👧 = U+1F468 ZWJ U+1F469 ZWJ U+1F467，计 5 个码点、8 个 UTF-16 码元、1 个字素簇。
 * limits.ts 导出空间个数 SPACE_LIMIT 和分类个数 CATEGORY_LIMIT。空间名、分类名、条目标题的长度在组件 maxLength 上。
 * 昵称不设 maxLength（浏览器按 UTF-16 码元截断），上限是 NICKNAME_MAX。
 */
import { createElement, useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '@/mocks/node';
import { knowledgeHandlers, mockKnowledge } from '@/mocks/fe-b-knowledge';
import { SPACE_LIMIT } from '@/app/knowledge/_components/limits';
import { NICKNAME_MAX } from '@/lib/code-point-length';
import { ComposerProvider, useComposer } from '@/app/knowledge/_components/composer';
import { CreateSpaceDialog } from '@/app/knowledge/_components/CreateSpaceDialog';
import { NewCategory } from '@/app/knowledge/_components/CategoryActions';
import { EntryEditor } from '@/app/knowledge/entries/_components/EntryEditor';
import { AppShell } from '@/components/shell/AppShell';
import { str, strArray } from '@/server/http/validate';
import { parseEntryInput } from '@/server/kb/services/entries';
import { updateMe } from '@/server/kb/services/profile';
import {
  createCategory as createCategorySvc,
  createSpace as createSpaceSvc,
} from '@/server/kb/services/spaces';
import { renderWithProviders } from './components/render-with-providers';
import { memCtx } from './server/kb/helpers';

const push = vi.fn();
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/knowledge',
  useRouter: () => ({ push, replace: vi.fn() }),
}));

/** 家庭表情：男 ZWJ 女 ZWJ 女孩。码点 5，UTF-16 码元 8，字素簇 1。 */
const FAMILY = '\u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}';
const FAMILY_CPS = 5;
const SMILE = '\u{1F600}';

const ME = {
  id: 'u1',
  email: 'a@b.com',
  nickname: null,
  onboarded: true,
  target_roles: ['data_dev'],
};

type Write = { method: string; url: string; body: string };
const writes: Write[] = [];
let restoreFetch: (() => void) | null = null;

beforeEach(() => {
  writes.length = 0;
  push.mockReset();
  const prev = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = (
      init?.method ?? (input instanceof Request ? input.method : 'GET')
    ).toUpperCase();
    const raw = init?.body ?? (input instanceof Request ? await input.clone().text() : '');
    if (method !== 'GET' && method !== 'HEAD') {
      writes.push({ method, url, body: typeof raw === 'string' ? raw : '' });
    }
    return prev(input as RequestInfo, init);
  }) as typeof fetch;
  restoreFetch = () => {
    globalThis.fetch = prev;
  };
  server.use(
    ...knowledgeHandlers,
    http.get('*/api/v1/me', () => HttpResponse.json(ME)),
  );
  mockKnowledge.reset();
  localStorage.clear();
});

afterEach(() => {
  restoreFetch?.();
  restoreFetch = null;
  cleanup();
});

function OpenSpace() {
  const c = useComposer();
  useEffect(() => {
    c.setCreateSpaceOpen(true);
  }, [c]);
  return createElement(CreateSpaceDialog);
}

function maxAttr(el: Element): number | null {
  const raw = el.getAttribute('maxlength');
  if (raw == null) return null;
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** 码点个数，与 validate.ts `[...s].length` 同一规则。 */
const cps = (s: string) => [...s].length;

/** 恰好 limit 个码点，且含家庭表情（limit >= 5 时）。 */
function exactCodePoints(limit: number): string {
  const n = Math.floor(limit / FAMILY_CPS);
  return FAMILY.repeat(n) + '中'.repeat(limit - n * FAMILY_CPS);
}

async function outcome(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
    return undefined;
  } catch (e) {
    const reason = (e as { details?: { reason?: string } }).details?.reason;
    if (!reason) throw e;
    return reason;
  }
}

async function backendMax(run: (value: string) => Promise<unknown>): Promise<number> {
  const ok = async (n: number) => (await outcome(() => run('中'.repeat(n)))) === undefined;
  let lo = 0;
  let hi = 1;
  while (hi <= 400 && (await ok(hi))) {
    lo = hi;
    hi *= 2;
  }
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (mid === lo) break;
    if (await ok(mid)) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

function lengthError(): HTMLElement | undefined {
  return screen.queryAllByRole('alert').find((el) => /过长|最多|上限/.test(el.textContent ?? ''));
}

async function settle(match: (w: Write) => boolean, from: number): Promise<Write[]> {
  try {
    await waitFor(() => {
      expect(writes.slice(from).some(match)).toBe(true);
    });
  } catch {
    return writes.slice(from).filter(match);
  }
  return writes.slice(from).filter(match);
}

const spacePost = (w: Write) => w.method === 'POST' && /\/spaces$/.test(w.url.split('?')[0] ?? '');
const categoryPost = (w: Write) =>
  w.method === 'POST' && /\/categories$/.test(w.url.split('?')[0] ?? '');
const entryPatch = (w: Write) => w.method === 'PATCH' && /\/entries\//.test(w.url);
const mePatch = (w: Write) => w.method === 'PATCH' && /\/me$/.test(w.url.split('?')[0] ?? '');

function jsonName(body: string): string | undefined {
  return (JSON.parse(body) as { name?: string }).name;
}
function jsonTitle(body: string): string | undefined {
  return (JSON.parse(body) as { title?: string }).title;
}
function jsonPoint(body: string): string | undefined {
  return (JSON.parse(body) as { key_points?: string[] }).key_points?.[0];
}
function jsonNick(body: string): string | undefined {
  return (JSON.parse(body) as { nickname?: string }).nickname;
}

async function openSpace(): Promise<HTMLElement | null> {
  renderWithProviders(createElement(ComposerProvider, null, createElement(OpenSpace)));
  return screen.findByTestId('space-name');
}
async function openCategory(): Promise<HTMLElement | null> {
  const spaceId = mockKnowledge.state.spaces[0]!.id!;
  renderWithProviders(createElement(NewCategory, { spaceId }));
  fireEvent.click(screen.getByTestId('new-category'));
  return screen.findByTestId('new-category-name');
}
async function openTitle(): Promise<HTMLElement | null> {
  const entryId = mockKnowledge.state.entries[0]!.id!;
  renderWithProviders(createElement(EntryEditor, { entryId }));
  return screen.findByTestId('title');
}
async function openPoint(): Promise<HTMLElement | null> {
  const entryId = mockKnowledge.state.entries[0]!.id!;
  renderWithProviders(createElement(EntryEditor, { entryId }));
  return screen.findByTestId('key-points');
}
async function openNickname(): Promise<HTMLElement | null> {
  renderWithProviders(createElement(AppShell, null, createElement('p', null, '设置')));
  return screen.queryByRole('textbox', { name: '昵称' });
}

type Field = {
  id: string;
  limit: number;
  /** 要点走 strArray，其余走 str。 */
  array?: boolean;
  constantDefect: string | null;
  atLimitDefect: string | null;
  overDefect: string | null;
  open: () => Promise<HTMLElement | null>;
  clickId: string;
  match: (w: Write) => boolean;
  read: (body: string) => string | undefined;
  run: (value: string) => Promise<unknown>;
};

const spaceRun = (value: string) => createSpaceSvc(memCtx(), { name: value });
const categoryRun = async (value: string) => {
  const ctx = memCtx();
  const space = await createSpaceSvc(ctx, { name: '库' });
  return createCategorySvc(ctx, space.id, { name: value });
};

const FIELDS: Field[] = [
  {
    id: 'Q7-11-space-name',
    limit: 20,
    constantDefect: null,
    atLimitDefect: null,
    overDefect:
      'Q7-11-space-name: 21 code points shows no inline length error and the create request is still sent',
    open: openSpace,
    clickId: 'create-space-submit',
    match: spacePost,
    read: jsonName,
    run: spaceRun,
  },
  {
    id: 'Q7-11-category-name',
    limit: 20,
    constantDefect: null,
    atLimitDefect: null,
    overDefect:
      'Q7-11-category-name: 21 code points shows no inline length error and the create request is still sent',
    open: openCategory,
    clickId: 'new-category-submit',
    match: categoryPost,
    read: jsonName,
    run: categoryRun,
  },
  {
    id: 'Q7-11-entry-title',
    limit: 100,
    constantDefect: null,
    atLimitDefect: null,
    overDefect:
      'Q7-11-entry-title: 101 code points shows no inline length error and the save request is still sent',
    open: openTitle,
    clickId: 'save',
    match: entryPatch,
    read: jsonTitle,
    run: async (value) => parseEntryInput({ title: value }),
  },
  {
    id: 'Q7-11-key-point',
    limit: 100,
    array: true,
    constantDefect: 'Q7-11-key-point: key point textarea has no maxLength, backend item max is 100',
    atLimitDefect: null,
    overDefect:
      'Q7-11-key-point: 101 code points shows no inline length error and the save request is still sent',
    open: openPoint,
    clickId: 'save',
    match: entryPatch,
    read: jsonPoint,
    run: async (value) => parseEntryInput({ key_points: [value] }),
  },
  {
    id: 'Q7-11-nickname',
    limit: 20,
    constantDefect: null,
    atLimitDefect:
      'Q7-11-nickname: no nickname field, a 20-code-point nickname cannot be submitted',
    overDefect: 'Q7-11-nickname: no nickname field to show an inline error or block the request',
    open: openNickname,
    clickId: 'save-nickname',
    match: mePatch,
    read: jsonNick,
    run: async (value) => updateMe(memCtx(), { nickname: value }),
  },
];

function register(defect: string | null, title: string, fn: () => Promise<void>) {
  if (defect) it(defect, fn);
  else it(title, fn);
}

async function sentValues(field: Field): Promise<string[]> {
  const from = writes.length;
  await act(async () => {
    fireEvent.click(screen.getByTestId(field.clickId));
  });
  const got = await settle(field.match, from);
  return got.map((w) => field.read(w.body)).filter((v): v is string => v !== undefined);
}

async function expectBackendCodePoints(field: Field) {
  expect(cps(FAMILY)).toBe(FAMILY_CPS);
  expect(FAMILY.length).toBe(8);
  const seg = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  expect([...seg.segment(FAMILY)].length).toBe(1);

  const limit = field.limit;
  const cjk = '中'.repeat(limit);
  const cjkOver = '中'.repeat(limit + 1);
  const exact = exactCodePoints(limit);
  const over = `${exact}中`;
  const graphemes = FAMILY.repeat(limit);
  const emoji = SMILE.repeat(limit);

  expect(cps(cjk)).toBe(limit);
  expect(cps(exact)).toBe(limit);
  expect(exact.includes(FAMILY)).toBe(true);
  expect(cps(over)).toBe(limit + 1);
  expect([...seg.segment(graphemes)].length).toBe(limit);
  expect(cps(graphemes)).toBe(limit * FAMILY_CPS);
  expect(cps(emoji)).toBe(limit);
  expect(emoji.length).toBe(limit * 2);

  expect(await outcome(() => field.run(cjk))).toBeUndefined();
  expect(await outcome(() => field.run(cjkOver))).toBe(`max_length_${limit}`);
  expect(await outcome(() => field.run(exact))).toBeUndefined();
  expect(await outcome(() => field.run(over))).toBe(`max_length_${limit}`);
  expect(await outcome(() => field.run(graphemes))).toBe(`max_length_${limit}`);
  expect(await outcome(() => field.run(emoji))).toBeUndefined();

  if (field.array) {
    expect(strArray([exact], 'v', 10, limit)).toEqual([exact]);
    expect(() => strArray([over], 'v', 10, limit)).toThrow();
  } else {
    expect(str(exact, 'v', { max: limit })).toBe(exact);
    expect(() => str(over, 'v', { max: limit })).toThrow();
  }
}

for (const field of FIELDS) {
  describe(field.id, () => {
    register(
      field.constantDefect,
      `${field.id} frontend constant === backend constant`,
      async () => {
        const el = await field.open();
        const fe = el ? maxAttr(el) : null;
        const be = await backendMax(field.run);
        if (field.id === 'Q7-11-nickname') {
          expect(el).not.toBeNull();
          expect(fe).toBeNull();
          expect(NICKNAME_MAX).toBe(be);
          expect(be).toBe(field.limit);
          return;
        }
        expect(fe).toBe(be);
        expect(be).toBe(field.limit);
        if (field.id === 'Q7-11-space-name') expect(SPACE_LIMIT).toBe(20);
      },
    );

    register(field.atLimitDefect, `${field.id} at limit passes`, async () => {
      for (const value of ['中'.repeat(field.limit), exactCodePoints(field.limit)]) {
        cleanup();
        writes.length = 0;
        const el = await field.open();
        expect(el).not.toBeNull();
        fireEvent.change(el!, { target: { value } });
        expect(await outcome(() => field.run(value))).toBeUndefined();
        expect(await sentValues(field)).toContain(value);
      }
    });

    register(field.overDefect, `${field.id} limit+1 inline error and no request`, async () => {
      for (const value of [`${'中'.repeat(field.limit)}中`, `${exactCodePoints(field.limit)}中`]) {
        cleanup();
        writes.length = 0;
        const el = await field.open();
        expect(el).not.toBeNull();
        fireEvent.change(el!, { target: { value } });
        expect(cps(value)).toBe(field.limit + 1);
        expect(await outcome(() => field.run(value))).toBe(`max_length_${field.limit}`);
        expect(await sentValues(field)).toEqual([]);
        expect(lengthError()).toBeTruthy();
      }
    });

    it(`${field.id} counts CJK and family emoji by code points`, async () => {
      await expectBackendCodePoints(field);
    });
  });
}
