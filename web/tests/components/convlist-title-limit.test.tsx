// @vitest-environment jsdom
/**
 * AC-10-1 / AC-G-11 会话标题长度。只补对照表以外的缺口。
 *
 * 已有覆盖（这里不重复这些断言）：
 *
 * | 检查 | 用例 |
 * |---|---|
 * | 服务端回退恰好 30 个码点，第 30 个保留、第 31 个切掉 | `web/tests/server/kb/routes-messages.test.ts` `AC-10-1: 回退标题仍按 50 个码点截断，第 30 个应保留、第 31 个应切掉` |
 * | 服务端回退第 30 个码点是完整 emoji，不拆代理对 | 同文件 `AC-10-1: emoji 按 1 个码点计入时回退仍截到 50，应保留第 30 个码点并切掉第 31 个` |
 * | 首条消息写出标题；再发不覆盖 | 同文件 `AC-10-1 首条消息成功后会话有标题`、`AC-10-1 再发消息不覆盖已有标题` |
 * | PATCH 50 成功；51 含 emoji 或孤立高位代理返回 400，reason=max_length_50 | `web/tests/server/kb/routes-chat.test.ts` `AC-10-1 PATCH 标题 50 个码点成功，51 个含 emoji 或孤立代理项返回 400` |
 * | 客户端 titleFallback 按 30 个码点截，emoji 不拆，先 trim | `web/tests/chat-prompt.test.ts` |
 * | mock 标题失败时截成 30 个「甲」 | `web/tests/chat-api.test.ts` `AC-10-1 首句生成标题并置顶；标题失败时截取前 30 字` |
 * | mock PATCH：空与空白 400；50 个码点（含 emoji）trim 后保存；51 个码点 400 且 field=title | 同文件 `重命名标题：空与纯空白拒绝，50 个码点保存 trim 后的值，51 个码位拒绝` |
 * | ConvList：30 与 50 个汉字可保存；0、空白、51 个汉字不提交 | `web/tests/components/chat-convlist.test.tsx` |
 * | ConvList：49 个汉字加一个 emoji 共 50 个码点可保存 | 同文件 |
 * | ConvList：400 且 details 只有 field=title 时用对照表文案，原标题还在 | 同文件 `服务端 400 VALIDATION_ERROR 时保留原标题，并用对照表文案提示` |
 * | 列表与主区展示已经截好的 30 个码点 | `web/tests/components/chat-contract.test.tsx` `AC-10-1 标题失败时主区和列表显示前 30 个码点` |
 *
 * 码点用 `[...s].length`，与 `validate.ts` 的 `str` 相同。不按 UTF-16 码元，也不按字素簇。
 * 家庭表情 👨‍👩‍👧 = U+1F468 ZWJ U+1F469 ZWJ U+1F467，5 个码点、8 个 UTF-16 码元、1 个字素簇。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { createConversation, updateConversation } from '@/lib/chat/api';
import { ApiError, resolveError } from '@/lib/errors';
import { mockChat } from '@/mocks/fe-b-chat';
import { server } from '@/mocks/node';
import { HttpError } from '@/server/http/respond';
import {
  createConversation as createConvRow,
  updateConversation as patchConvRow,
} from '@/server/kb/services/conversations';
import { sendMessage } from '@/server/kb/services/messages';
import { memCtx } from '../server/kb/helpers';
import { nav } from '../chat-nav';
import { renderWithProviders } from './render-with-providers';

vi.mock('next/navigation', async () => {
  const m = await import('../chat-nav');
  return {
    useSearchParams: () => m.useNavSearch(),
    usePathname: () => m.nav.pathname,
    useRouter: () => ({ push: m.nav.push, replace: m.nav.replace, prefetch: () => undefined }),
  };
});

import { ConvList } from '@/app/chat/_components/ConvList';

/** 一个完整 emoji：1 个码点，一对代理项。 */
const FACE = '😀';
/** 不成对的高位代理。后面若不是低位代理，就仍是 1 个码点。 */
const LONE_HIGH = '\uD83D';
/** 男 ZWJ 女 ZWJ 女孩。 */
const FAMILY = '\u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}';

function loneSurrogateCount(value: string): number {
  let n = 0;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) i += 1;
      else n += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      n += 1;
    }
  }
  return n;
}

function titleOf(id: string) {
  return mockChat.state.convs.find((c) => c.id === id)?.title ?? null;
}

function renderList() {
  return renderWithProviders(
    <ConvList type="chat" createLabel="+ 新建对话" onCreate={() => undefined} />,
  );
}

async function openRename(title: string) {
  const row = (await screen.findByRole('button', { name: title })).closest('li') as HTMLElement;
  fireEvent.click(withinRow(row, '会话菜单'));
  fireEvent.click(withinRow(row, '重命名'));
}

function withinRow(row: HTMLElement, name: string) {
  const buttons = row.querySelectorAll('button');
  const found = [...buttons].find(
    (b) => b.textContent === name || b.getAttribute('aria-label') === name,
  );
  if (!found) throw new Error(`missing ${name}`);
  return found;
}

/** 点保存后等到 PATCH 结束。客户端直接拒绝时不会发 PATCH。 */
async function saveRename(next: string) {
  const gate = { started: false, done: false };
  const prev = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = (
      init?.method ?? (typeof input !== 'string' && !(input instanceof URL) ? input.method : 'GET')
    ).toUpperCase();
    const patch = method === 'PATCH' && url.includes('/conversations/');
    if (patch) gate.started = true;
    try {
      return await prev(input, init);
    } finally {
      if (patch) gate.done = true;
    }
  }) as typeof fetch;
  try {
    fireEvent.change(screen.getByRole('textbox', { name: '会话标题' }), {
      target: { value: next },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '保存' }));
    });
    if (!gate.started) {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 50));
      });
    }
    if (gate.started) {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 0));
      });
    }
  } finally {
    globalThis.fetch = prev;
  }
  return gate.started;
}

beforeEach(() => {
  nav.pathname = '/chat';
  nav.reset();
});
afterEach(() => {
  cleanup();
});

describe('AC-10-1 服务端回退标题 30 个码点', () => {
  it('AC-10-1 前面已有代理对时，第 30 个码点的孤立代理项保留，不拆开也不配成 emoji', async () => {
    // 已有用例把 emoji 放在第 30 位，前面全是 BMP，UTF-16 下标和码点下标直到那里才分开。
    // 这里开头就是一个完整 emoji，第 30 个码点是孤立高位代理，后面是汉字，不能配成一对。
    const content = `${FACE}${'甲'.repeat(28)}${LONE_HIGH}丙${'丁'.repeat(10)}`;
    expect([...content]).toHaveLength(41);
    expect(content.length).toBe(42);
    const expected = `${FACE}${'甲'.repeat(28)}${LONE_HIGH}`;
    expect([...expected]).toHaveLength(30);
    expect(content.slice(0, 30)).not.toBe(expected);

    const ctx = memCtx();
    const created = await createConvRow(ctx, { type: 'chat' });
    const res = await sendMessage(ctx, created.id, { content });
    expect(res.status).toBe(200);
    await res.text();
    const title = (await ctx.repo.getConversation(ctx.userId, created.id))?.title ?? '';
    expect(title).toBe(expected);
    expect([...title]).toHaveLength(30);
    expect(title.startsWith(FACE)).toBe(true);
    expect(title.endsWith(LONE_HIGH)).toBe(true);
    expect(title.includes('丙')).toBe(false);
    expect(loneSurrogateCount(title)).toBe(1);
  });
});

describe('AC-10-1 AC-G-11 ConvList 重命名长度', () => {
  it('AC-10-1 AC-G-11 恰好 50 个码点的家庭表情可以保存，代理对不被拆开', async () => {
    const next = FAMILY.repeat(10);
    expect([...next]).toHaveLength(50);
    expect(next.length).toBe(80);
    expect([...new Intl.Segmenter('zh', { granularity: 'grapheme' }).segment(next)]).toHaveLength(
      10,
    );
    expect(loneSurrogateCount(next)).toBe(0);

    const c = await createConversation({ type: 'chat', use_kb: false });
    await updateConversation(c.id!, { title: '待改家庭' });
    renderList();
    await openRename('待改家庭');
    expect(screen.getByRole('textbox', { name: '会话标题' }).getAttribute('maxlength')).toBeNull();
    fireEvent.change(screen.getByRole('textbox', { name: '会话标题' }), {
      target: { value: next },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByRole('button', { name: next })).toBeTruthy();
    expect(titleOf(c.id!)).toBe(next);
    expect(loneSurrogateCount(titleOf(c.id!) ?? '')).toBe(0);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('AC-10-1 AC-G-11 家庭表情再加 1 个码点是 51，不提交', async () => {
    // 10 个家庭表情 + 1 个汉字 = 51 个码点，但只有 11 个字素簇。按字素簇计数会放行。
    const tooLong = `${FAMILY.repeat(10)}甲`;
    expect([...tooLong]).toHaveLength(51);
    expect([
      ...new Intl.Segmenter('zh', { granularity: 'grapheme' }).segment(tooLong),
    ]).toHaveLength(11);
    const c = await createConversation({ type: 'chat', use_kb: false });
    await updateConversation(c.id!, { title: '不能再长' });
    renderList();
    await openRename('不能再长');
    const submitted = await saveRename(tooLong);
    expect(submitted).toBe(false);
    expect(titleOf(c.id!)).toBe('不能再长');
    expect(screen.queryByRole('button', { name: tooLong })).toBeNull();
    expect(loneSurrogateCount(titleOf(c.id!) ?? '')).toBe(0);
  });

  it('AC-10-1 AC-G-11 第 51 个码点是 emoji 时不提交，也不把代理对拆开写入', async () => {
    const tooLong = `${'题'.repeat(50)}${FACE}`;
    expect([...tooLong]).toHaveLength(51);
    expect(tooLong.length).toBe(52);
    const c = await createConversation({ type: 'chat', use_kb: false });
    await updateConversation(c.id!, { title: '不能拆开' });
    renderList();
    await openRename('不能拆开');
    const submitted = await saveRename(tooLong);
    expect(submitted).toBe(false);
    expect(titleOf(c.id!)).toBe('不能拆开');
    expect(screen.getByRole('button', { name: '不能拆开' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: tooLong })).toBeNull();
    expect(loneSurrogateCount(titleOf(c.id!) ?? '')).toBe(0);
  });

  it('AC-10-1 AC-G-11 服务端 PATCH 51 返回 400，重命名红字用同一个文案 key', async () => {
    // 50 / 51 的状态码已在 routes-chat。这里把服务端那份 details 接到 ConvList 的红字上。
    const ctx = memCtx();
    const created = await createConvRow(ctx, { type: 'chat' });
    const fifty = `${'名'.repeat(49)}${FACE}`;
    expect([...fifty]).toHaveLength(50);
    expect(fifty.length).toBe(51);
    expect((await patchConvRow(ctx, created.id, { title: fifty })).title).toBe(fifty);

    const tooLong = `${fifty}乙`;
    expect([...tooLong]).toHaveLength(51);
    let rejected: HttpError | undefined;
    try {
      await patchConvRow(ctx, created.id, { title: tooLong });
    } catch (e) {
      rejected = e as HttpError;
    }
    expect(rejected).toBeInstanceOf(HttpError);
    expect(rejected?.status).toBe(400);
    expect(rejected?.code).toBe('VALIDATION_ERROR');
    expect(rejected?.details).toEqual({ field: 'title', reason: 'max_length_50' });
    const body = {
      code: 'VALIDATION_ERROR' as const,
      message: rejected?.message ?? '',
      details: rejected?.details,
    };
    const serverKey = resolveError(body).key;
    expect(serverKey).toBe('prep.title_too_long');

    const c = await createConversation({ type: 'chat', use_kb: false });
    await updateConversation(c.id!, { title: '服务端键' });
    server.use(
      http.patch('*/api/v1/conversations/:conversationId', () =>
        HttpResponse.json(body, { status: 400 }),
      ),
    );
    renderList();
    await openRename('服务端键');
    fireEvent.change(screen.getByRole('textbox', { name: '会话标题' }), {
      target: { value: '短标题' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    const alert = await screen.findByRole('alert');
    expect(alert.getAttribute('data-copy-key')).toBe(serverKey);
    expect(alert.textContent).toBe(resolveError(body).text);
    expect(titleOf(c.id!)).toBe('服务端键');
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it.fails('AC-10-1 AC-G-11: 前端 PATCH 51 的文案 key 与服务端相同', async () => {
    // DEFECT: web/src/mocks/fe-b-chat.ts 超长标题只回 details.field=title，没有 reason=max_length_50。
    // 对照表因此落到 common.error。服务端 str() 回 reason=max_length_50，key 是 prep.title_too_long。
    // ConvList 自己在超过 50 个码点时直接关对话框，不发这支 PATCH。
    const ctx = memCtx();
    const created = await createConvRow(ctx, { type: 'chat' });
    const tooLong = `${'名'.repeat(50)}${FACE}`;
    expect([...tooLong]).toHaveLength(51);
    let serverKey = '';
    try {
      await patchConvRow(ctx, created.id, { title: tooLong });
    } catch (e) {
      const failed = e as HttpError;
      serverKey = resolveError({
        code: 'VALIDATION_ERROR',
        message: failed.message,
        details: failed.details,
      }).key;
    }
    expect(serverKey).toBe('prep.title_too_long');

    const c = await createConversation({ type: 'chat', use_kb: false });
    let clientKey = '';
    try {
      await updateConversation(c.id!, { title: tooLong });
    } catch (e) {
      expect(e).toBeInstanceOf(ApiError);
      const api = e as ApiError;
      expect(api.status).toBe(400);
      clientKey = resolveError(api).key;
    }
    expect(clientKey).toBe(serverKey);
  });

  it.fails('AC-10-1: PATCH 空标题应返回 400，openapi minLength 1', async () => {
    // DEFECT: conversations.ts 的 patchOf 对 title 只设 max:50 和 trim，没有 min:1。
    // api/openapi.yaml updateConversation 的 title 是 minLength 1、maxLength 50。空串仍被写入。
    const ctx = memCtx();
    const created = await createConvRow(ctx, { type: 'chat' });
    await patchConvRow(ctx, created.id, { title: '原标题' });
    await expect(patchConvRow(ctx, created.id, { title: '' })).rejects.toMatchObject({
      status: 400,
    });
    expect((await ctx.repo.getConversation(ctx.userId, created.id))?.title).toBe('原标题');
  });
});
