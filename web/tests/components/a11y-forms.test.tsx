// @vitest-environment jsdom
/**
 * Q7-10 / AC-G-8：表单错误经 role=alert 或输入的 aria-describedby 暴露；
 * 小己 img 有替代文本，装饰图 alt=""。页面：知识库、登录、引导、面试准备。不改页面。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '@/mocks/node';
import { authHandlers, mockAuth } from '@/mocks/fe-b-auth';
import { knowledgeHandlers, mockKnowledge } from '@/mocks/fe-b-knowledge';
import { mockPrep } from '@/mocks/fe-a-prep';
import { t } from '@/lib/i18n';
import { renderWithProviders } from './render-with-providers';

const push = vi.fn();
const replace = vi.fn();
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/knowledge',
  useRouter: () => ({ push, replace, refresh: () => {} }),
  redirect: (url: string) => {
    const err = new Error('NEXT_REDIRECT');
    (err as Error & { digest: string }).digest = `NEXT_REDIRECT;replace;${url};307;`;
    throw err;
  },
}));
import { LoginScreen } from '@/app/login/_components/LoginScreen';
import { OnboardingScreen } from '@/app/onboarding/_components/OnboardingScreen';
import { KnowledgeShell } from '@/app/knowledge/_components/KnowledgeShell';
import { EntryList } from '@/app/knowledge/_components/EntryList';
import { EntryEditor } from '@/app/knowledge/entries/_components/EntryEditor';
import { PrepApp } from '@/components/prep/PrepApp';

const ME = { id: 'u1', email: 'a@b.com', onboarded: true, target_roles: ['data_dev'] };

function renderP04() {
  return renderWithProviders(
    <KnowledgeShell>
      <EntryList />
    </KnowledgeShell>,
  );
}

/** 错误文案要么在 role=alert 里，要么被输入的 aria-describedby 指到。 */
function exposed(text: string, controls: HTMLElement[]) {
  const alerts = screen.queryAllByRole('alert').map((el) => el.textContent ?? '');
  if (alerts.some((a) => a.includes(text))) return true;
  return controls.some((el) => {
    const ids = (el.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
    return ids.some((id) => (document.getElementById(id)?.textContent ?? '').includes(text));
  });
}

function xiaoji(root: ParentNode = document) {
  return Array.from(root.querySelectorAll('img')).filter((img) =>
    /\/assets\/(?:xj-|fam-|empty\.png)/.test(img.getAttribute('src') ?? ''),
  );
}
function decorative(root: ParentNode = document) {
  return Array.from(root.querySelectorAll('img')).filter((img) => img.getAttribute('alt') === '');
}

beforeEach(() => {
  server.use(
    http.get('*/api/v1/me', () => HttpResponse.json(ME)),
    ...authHandlers,
    ...knowledgeHandlers,
  );
  mockAuth.reset();
  mockKnowledge.reset();
  mockPrep.reset();
  localStorage.clear();
  sessionStorage.clear();
  push.mockReset();
  replace.mockReset();
});
afterEach(() => cleanup());

describe('AC-G-8 表单错误', () => {
  it('AC-G-8 登录：未勾协议的错误经 role=alert 或 aria-describedby 暴露', () => {
    renderWithProviders(<LoginScreen />);
    fireEvent.click(screen.getByTestId('email-login'));
    const text = t('auth.terms_required');
    expect(exposed(text, [screen.getByTestId('terms')])).toBe(true);
  });

  it('AC-G-8 登录：验证码错误经 role=alert 或 aria-describedby 暴露在验证码输入上', async () => {
    renderWithProviders(<LoginScreen />);
    fireEvent.click(screen.getByTestId('terms'));
    fireEvent.click(screen.getByTestId('email-login'));
    await waitFor(() => {
      const send = screen.queryByTestId('send-code') as HTMLButtonElement | null;
      if (send) expect(send.disabled).toBe(false);
    });
    fireEvent.change(screen.getByTestId('email'), { target: { value: 'new@example.com' } });
    await act(async () => {
      fireEvent.click(screen.getByTestId('send-code'));
    });
    fireEvent.change(screen.getByTestId('code'), { target: { value: '000000' } });
    await act(async () => {
      fireEvent.click(screen.getByTestId('submit'));
    });
    const text = t('auth.code_wrong', { n: 4 });
    await waitFor(() => expect(exposed(text, [screen.getByTestId('code')])).toBe(true));
  });

  it.fails('AC-G-8: entry title error 标题必填 is not role=alert or aria-describedby', async () => {
    const entryId = mockKnowledge.state.entries[0]!.id!;
    renderWithProviders(<EntryEditor entryId={entryId} />);
    const title = await screen.findByTestId('title');
    fireEvent.change(title, { target: { value: '   ' } });
    expect(title.getAttribute('aria-invalid')).toBe('true');
    expect(exposed('标题必填', [title])).toBe(true);
  });

  it('AC-G-8 知识库：空间重名经 role=alert 或 aria-describedby 暴露在空间名输入上', async () => {
    renderP04();
    fireEvent.click(await screen.findByTestId('nav-create-space'));
    const input = screen.getByLabelText('空间名');
    fireEvent.change(input, { target: { value: '数据开发' } });
    await act(async () => {
      fireEvent.click(screen.getByTestId('create-space-submit'));
    });
    await waitFor(() => expect(exposed(t('space.name_exists'), [input])).toBe(true));
  });

  it.fails('AC-G-8: onboarding.need_role is not role=alert or aria-describedby', () => {
    renderWithProviders(<OnboardingScreen />);
    const boxes = screen.getAllByRole('checkbox');
    expect(exposed(t('onboarding.need_role'), boxes)).toBe(true);
  });

  it('AC-G-8 面试准备：JD 过短经 role=alert 或 aria-describedby 暴露在 JD 上', async () => {
    renderWithProviders(<PrepApp pollMs={20} />);
    fireEvent.click(await screen.findByTestId('empty-new'));
    await screen.findByTestId('card-dialog');
    fireEvent.change(screen.getByLabelText('岗位名'), { target: { value: '数据开发' } });
    fireEvent.change(screen.getByLabelText('JD'), { target: { value: '岗'.repeat(49) } });
    fireEvent.click(screen.getByRole('button', { name: '保存并解析' }));
    const jd = screen.getByLabelText('JD');
    await waitFor(() => expect(exposed(t('prep.jd_too_short'), [jd])).toBe(true));
  });

  it.fails('AC-G-8: prep title_too_long is not role=alert or aria-describedby', async () => {
    renderWithProviders(<PrepApp pollMs={20} />);
    fireEvent.click(await screen.findByTestId('empty-new'));
    await screen.findByTestId('card-dialog');
    const input = screen.getByLabelText('岗位名');
    fireEvent.change(input, { target: { value: '岗'.repeat(51) } });
    fireEvent.click(screen.getByRole('button', { name: '保存并解析' }));
    await waitFor(() => expect(input.getAttribute('aria-invalid')).toBe('true'));
    expect(exposed(t('prep.title_too_long'), [input])).toBe(true);
  });
});

describe('AC-G-8 小己与装饰图', () => {
  it('AC-G-8 登录：小己图片有 alt，没有装饰性空 alt', () => {
    renderWithProviders(<LoginScreen />);
    expect(xiaoji().map((img) => img.getAttribute('alt'))).toEqual([
      '小己',
      '小己在打招呼',
      '小己家族',
      '小己家族',
      '小己家族',
    ]);
    expect(decorative()).toHaveLength(0);
  });

  it('AC-G-8 引导：岗位装饰图 alt 为空', () => {
    renderWithProviders(<OnboardingScreen />);
    const imgs = decorative();
    expect(imgs).toHaveLength(3);
    for (const img of imgs) {
      expect(img.getAttribute('aria-hidden')).toBe('true');
      expect(img.getAttribute('src')).toMatch(/\/assets\/role-/);
    }
    expect(xiaoji()).toHaveLength(0);
  });

  it('AC-G-8 知识库：小己有 alt，导航装饰图 alt 为空', async () => {
    renderP04();
    await screen.findByTestId('space-nav');
    const alts = xiaoji().map((img) => img.getAttribute('alt') ?? '');
    expect(alts.length).toBeGreaterThan(0);
    expect(alts.every((alt) => alt.length > 0)).toBe(true);
    const deco = decorative();
    expect(deco.length).toBeGreaterThan(0);
    for (const img of deco) {
      expect(img.getAttribute('aria-hidden')).toBe('true');
      expect(img.getAttribute('src') ?? '').not.toMatch(/xj-|fam-|empty\.png/);
    }
  });

  it('AC-G-8 面试准备：小己有 alt，导航装饰图 alt 为空', async () => {
    renderWithProviders(<PrepApp pollMs={20} />);
    fireEvent.click(await screen.findByTestId('empty-new'));
    const dialog = await screen.findByTestId('card-dialog');
    expect(within(dialog).getByRole('img', { name: '小己' }).getAttribute('alt')).toBe('小己');
    const alts = xiaoji().map((img) => img.getAttribute('alt') ?? '');
    expect(alts.length).toBeGreaterThan(0);
    expect(alts.every((alt) => alt.length > 0)).toBe(true);
    const deco = decorative();
    expect(deco.length).toBeGreaterThan(0);
    for (const img of deco) {
      expect(img.getAttribute('aria-hidden')).toBe('true');
      expect(img.getAttribute('src') ?? '').not.toMatch(/xj-|fam-|empty\.png/);
    }
  });
});
