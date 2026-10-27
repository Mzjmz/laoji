// @vitest-environment jsdom
/**
 * AC-15-2 / AC-15-4。设置页：注销只有邮件申请说明；昵称按码点。
 * 不重复 C10a 的头像、额度、导出隐藏和停用态。
 * 文案只用附录 F 已有 key。注销说明没有对应 key 时用 it.fails，不新造 key，不改产品代码。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '@/mocks/node';
import { COPY } from '@/lib/generated/error-map';
import { t } from '@/lib/i18n';
import { renderWithProviders } from './render-with-providers';

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/settings',
  useParams: () => ({}),
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
    prefetch: () => undefined,
  }),
}));

import SettingsPage from '@/app/settings/page';

/** 单个 emoji：1 个码点，2 个 UTF-16 码元。 */
const SMILE = '\u{1F600}';
/** 家庭表情：男 ZWJ 女 ZWJ 女孩。5 个码点，8 个 UTF-16 码元，1 个字素簇。 */
const FAMILY = '\u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}';

const NICK_KEY = 'profile.nickname_too_long' as const;
const NICK_TEXT = t(NICK_KEY);

const ME = {
  id: 'u1',
  email: 'demo@example.com',
  nickname: '老己',
  onboarded: true,
};

const calls: string[] = [];
const patches: string[] = [];

const codePoints = (value: string) => [...value].length;

/** 恰好 n 个码点，且含 emoji，因此 UTF-16 长度大于码点数。 */
function nicknameOf(n: number, kind: 'smile' | 'family'): string {
  if (kind === 'smile') return `${'名'.repeat(n - 1)}${SMILE}`;
  const families = Math.floor(n / 5);
  return `${FAMILY.repeat(families)}${'名'.repeat(n - families * 5)}`;
}

/** 附录 F 里同时写明注销、邮件申请和「7 个工作日」的 key。没有则不能给说明配文案。 */
function deletionNoteKeys(): string[] {
  return Object.entries(COPY)
    .filter(
      ([, text]) => text.includes('7 个工作日') && text.includes('注销') && /邮件|邮箱/.test(text),
    )
    .map(([key]) => key);
}

function isSelfServiceDelete(el: HTMLElement): boolean {
  const blob = `${el.textContent ?? ''} ${el.getAttribute('aria-label') ?? ''} ${el.getAttribute('data-testid') ?? ''}`;
  return /注销|删除账号|delete[-_ ]?account/i.test(blob);
}

function renderPage() {
  return renderWithProviders(<SettingsPage />);
}

async function ready() {
  await screen.findByRole('heading', { name: '账号' });
  await screen.findByDisplayValue('老己');
  return screen.getByRole('textbox', { name: '昵称' });
}

beforeEach(() => {
  calls.length = 0;
  patches.length = 0;
  server.events.on('request:start', ({ request }) => {
    calls.push(`${request.method} ${request.url}`);
  });
  server.use(
    http.get('*/api/v1/me', () => HttpResponse.json(ME)),
    http.patch('*/api/v1/me', async ({ request }) => {
      const body = (await request.json()) as { nickname?: string };
      patches.push(body.nickname ?? '');
      return HttpResponse.json({ ...ME, nickname: body.nickname ?? null });
    }),
  );
});

afterEach(() => {
  cleanup();
  server.events.removeAllListeners();
});

describe('AC-15-2 / AC-15-4 设置页账号', () => {
  it('AC-15-2 设置页没有自助注销按钮，也不发起注销请求', async () => {
    renderPage();
    await ready();
    const buttons = screen.queryAllByRole('button').filter(isSelfServiceDelete);
    expect(buttons).toEqual([]);
    expect(calls.filter((line) => line.startsWith('DELETE'))).toEqual([]);
    expect(calls.some((line) => /\/account\b|\/users\b|deactivate/i.test(line))).toBe(false);
  });

  it.fails(
    'AC-15-2 设置页只有邮件申请注销说明（7 个工作日），且说明使用已有附录 F key',
    async () => {
      // DEFECT: 附录 F（docs/spec/error-codes.json）没有「邮件申请注销、7 个工作日」的文案 key。
      // 设置页也没有这段说明。不新增 key，不改产品代码。
      renderPage();
      await ready();
      const keys = deletionNoteKeys();
      expect(keys, 'DEFECT: 附录 F 没有注销邮件说明 key').not.toEqual([]);
      const note = document.querySelector(`[data-copy-key="${keys[0]}"]`);
      expect(note, 'DEFECT: 设置页没有渲染注销说明').not.toBeNull();
      expect(note!.textContent).toContain('7 个工作日');
      const scope = note!.closest('section') ?? note!.parentElement;
      expect(scope?.querySelector('button, [role="button"]')).toBeNull();
    },
  );

  it('AC-15-4 昵称 21 个码点（含 emoji）保存时提示 profile.nickname_too_long，且不提交', async () => {
    for (const kind of ['smile', 'family'] as const) {
      cleanup();
      patches.length = 0;
      const value = nicknameOf(21, kind);
      expect(codePoints(value)).toBe(21);
      expect(value.length).toBeGreaterThan(21);
      renderPage();
      const input = await ready();
      fireEvent.change(input, { target: { value } });
      expect((input as HTMLInputElement).value).toBe(value);
      fireEvent.click(screen.getByTestId('save-nickname'));
      const alert = await screen.findByRole('alert');
      expect(alert.getAttribute('data-copy-key')).toBe(NICK_KEY);
      expect(alert.textContent).toBe(NICK_TEXT);
      expect(patches).toEqual([]);
    }
  });

  it('AC-15-4 昵称 20 个码点（含 emoji）可以保存，不提示 profile.nickname_too_long', async () => {
    for (const kind of ['smile', 'family'] as const) {
      cleanup();
      patches.length = 0;
      const value = nicknameOf(20, kind);
      expect(codePoints(value)).toBe(20);
      expect(value.length).toBeGreaterThan(20);
      renderPage();
      const input = await ready();
      fireEvent.change(input, { target: { value } });
      expect((input as HTMLInputElement).value).toBe(value);
      expect(codePoints((input as HTMLInputElement).value)).toBe(20);
      fireEvent.click(screen.getByTestId('save-nickname'));
      await waitFor(() => {
        expect(patches).toContain(value);
      });
      expect(document.querySelector(`[data-copy-key="${NICK_KEY}"]`)).toBeNull();
      expect(screen.queryByText(NICK_TEXT)).toBeNull();
    }
  });
});
