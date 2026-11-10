// @vitest-environment jsdom
/**
 * AC-15-4。昵称按码点计长，不设 input maxLength。
 * maxLength 按 UTF-16 码元截断，19 个汉字加两个 😀（21 个码点、23 个码元）输不进去，
 * profile.nickname_too_long 就不会出现。文案只用附录 F 的这个 key。
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '@/mocks/node';
import { ToastProvider } from '@/components/ui/Toast';
import { makeQueryClient, qk } from '@/lib/api/hooks';
import type { Profile } from '@/lib/auth/api';
import { t } from '@/lib/i18n';
import { err } from '@/mocks/utils';
import { NicknameForm } from '@/components/settings/NicknameForm';
import { renderWithProviders } from './render-with-providers';

/** 单个 emoji：1 个码点，2 个 UTF-16 码元。 */
const SMILE = '\u{1F600}';

const NICK_KEY = 'profile.nickname_too_long' as const;
const NICK_TEXT = t(NICK_KEY);
const ERROR_ID = 'nickname-too-long';

const ME = {
  id: 'u1',
  email: 'demo@example.com',
  nickname: '老己',
  onboarded: true,
};

const patches: string[] = [];

/** 恰好 n 个汉字再加 count 个 emoji。 */
function hanAndSmile(han: number, smiles: number): string {
  return `${'名'.repeat(han)}${SMILE.repeat(smiles)}`;
}

function renderForm() {
  return renderWithProviders(<NicknameForm />);
}

async function ready() {
  await screen.findByDisplayValue('老己');
  return screen.getByRole('textbox', { name: '昵称' }) as HTMLInputElement;
}

beforeEach(() => {
  patches.length = 0;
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
});

describe('AC-15-4 昵称码点', () => {
  it('AC-15-4 20 个码点可以保存，不提示 profile.nickname_too_long', async () => {
    const value = hanAndSmile(18, 2);
    expect([...value]).toHaveLength(20);
    expect(value.length).toBe(22);

    renderForm();
    const input = await ready();
    expect(input.getAttribute('maxlength')).toBeNull();
    fireEvent.change(input, { target: { value } });
    expect(input.value).toBe(value);
    expect([...input.value]).toHaveLength(20);
    expect(screen.queryByRole('alert')).toBeNull();

    const button = screen.getByTestId('save-nickname') as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    await waitFor(() => expect(patches).toEqual([value]));
    expect(document.querySelector(`[data-copy-key="${NICK_KEY}"]`)).toBeNull();
    expect(screen.queryByText(NICK_TEXT)).toBeNull();
  });

  it('AC-15-4 21 个码点（19 个汉字加两个 emoji）提示 profile.nickname_too_long，保存禁用且不发 PATCH，删回 20 个码点后提示消失', async () => {
    const tooLong = hanAndSmile(19, 2);
    expect([...tooLong]).toHaveLength(21);
    expect(tooLong.length).toBe(23);
    const back = hanAndSmile(19, 1);
    expect([...back]).toHaveLength(20);
    expect(back.length).toBe(21);

    renderForm();
    const input = await ready();
    expect(input.getAttribute('maxlength')).toBeNull();
    fireEvent.change(input, { target: { value: tooLong } });
    expect(input.value).toBe(tooLong);
    expect([...input.value]).toHaveLength(21);

    const alert = await screen.findByRole('alert');
    expect(alert.id).toBe(ERROR_ID);
    expect(alert.getAttribute('data-copy-key')).toBe(NICK_KEY);
    expect(alert.textContent).toBe(NICK_TEXT);
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.getAttribute('aria-describedby')).toBe(ERROR_ID);

    const button = screen.getByTestId('save-nickname') as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    await act(async () => {
      await Promise.resolve();
    });
    expect(patches).toEqual([]);

    fireEvent.change(input, { target: { value: back } });
    expect(input.value).toBe(back);
    expect([...input.value]).toHaveLength(20);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.querySelector(`[data-copy-key="${NICK_KEY}"]`)).toBeNull();
    expect(input.getAttribute('aria-invalid')).not.toBe('true');
    expect(input.getAttribute('aria-describedby')).toBeNull();
    expect((screen.getByTestId('save-nickname') as HTMLButtonElement).disabled).toBe(false);
    expect(patches).toEqual([]);
  });
});

function renderTracked() {
  const client = makeQueryClient();
  client.setDefaultOptions({
    queries: { ...client.getDefaultOptions().queries, retry: false },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <NicknameForm />
      </ToastProvider>
    </QueryClientProvider>,
  );
  return { client, ...view };
}

describe('FX89-04 保存昵称失败', () => {
  it('PATCH /me 返回 500 或抛 TypeError 时输入还在，出现错误文案，qk.me 不是新昵称', async () => {
    const nextName = '新昵称';
    const cases: Array<{ name: string; respond: () => Response | Promise<Response> }> = [
      {
        name: '500',
        respond: () => err(500, 'INTERNAL_ERROR'),
      },
      {
        name: 'HttpResponse.error',
        respond: () => HttpResponse.error(),
      },
      {
        name: 'TypeError',
        respond: () => {
          throw new TypeError('offline');
        },
      },
    ];
    for (const item of cases) {
      cleanup();
      patches.length = 0;
      let hits = 0;
      server.use(
        http.patch('*/api/v1/me', () => {
          hits += 1;
          return item.respond();
        }),
      );
      const { client } = renderTracked();
      const input = await ready();
      const spy = vi.spyOn(client, 'setQueryData');
      fireEvent.change(input, { target: { value: nextName } });
      fireEvent.click(screen.getByTestId('save-nickname'));
      const alert = await screen.findByRole('alert');
      expect(alert.textContent, item.name).toBe(t('common.error'));
      expect(alert.getAttribute('data-copy-key'), item.name).toBe('common.error');
      expect(input.value, item.name).toBe(nextName);
      expect((screen.getByTestId('save-nickname') as HTMLButtonElement).disabled, item.name).toBe(
        false,
      );
      const meWrites = spy.mock.calls.filter((call) => {
        const key = call[0] as readonly unknown[];
        return Array.isArray(key) && key[0] === 'me';
      });
      expect(meWrites, item.name).toEqual([]);
      expect(client.getQueryData<Profile>(qk.me)?.nickname, item.name).toBe('老己');
      expect(patches, item.name).toEqual([]);
      fireEvent.click(screen.getByTestId('save-nickname'));
      await waitFor(() => expect(hits, item.name).toBe(2));
      expect(input.value, item.name).toBe(nextName);
      expect(client.getQueryData<Profile>(qk.me)?.nickname, item.name).toBe('老己');
      spy.mockRestore();
    }
  });
});
