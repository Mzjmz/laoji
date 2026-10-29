// @vitest-environment jsdom
/**
 * AC-15-4。昵称按码点计长，不设 input maxLength。
 * maxLength 按 UTF-16 码元截断，19 个汉字加两个 😀（21 个码点、23 个码元）输不进去，
 * profile.nickname_too_long 就不会出现。文案只用附录 F 的这个 key。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '@/mocks/node';
import { t } from '@/lib/i18n';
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
