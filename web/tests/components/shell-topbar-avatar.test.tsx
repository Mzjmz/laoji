// @vitest-environment jsdom
/**
 * 顶栏用户菜单：有 avatar_url 出 24px 图，否则出昵称首个码点，再没有则出邮箱缩写。
 * 可访问名称是昵称。顶栏不展示昵称全文，也不展示邮箱全文。
 * axe 只计 serious / critical。jsdom 不做布局，360 只锁可换行 class。
 */
import { createRequire } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '@/mocks/node';
import { renderWithProviders } from './render-with-providers';
import { assertNoFixedWidth, setViewport } from '../narrow';

vi.mock('next/navigation', () => ({
  usePathname: () => '/knowledge',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: () => undefined }),
  useSearchParams: () => new URLSearchParams(),
}));

import { AppShell, emailInitials } from '@/components/shell/AppShell';

const nodeRequire = createRequire(import.meta.url);

type AxeResults = {
  violations: { id: string; impact?: string | null; nodes: { target: unknown[] }[] }[];
};

const AVATAR = 'https://cdn.example.test/avatar.png';

function profile(patch: { nickname?: string | null; avatar_url?: string | null }) {
  return {
    id: 'u1',
    email: 'demo@example.com',
    nickname: null as string | null,
    avatar_url: null as string | null,
    onboarded: true,
    ...patch,
  };
}

function renderShell(body: ReturnType<typeof profile>, topRight?: string) {
  let hits = 0;
  server.use(
    http.get('*/api/v1/me', () => {
      hits += 1;
      return HttpResponse.json(body);
    }),
  );
  renderWithProviders(
    <AppShell showAccount={false} topRight={topRight ? <span>{topRight}</span> : undefined}>
      <p>主区</p>
    </AppShell>,
  );
  return {
    ready: () => waitFor(() => expect(hits).toBeGreaterThan(0)),
  };
}

async function seriousOf(root: Element): Promise<string[]> {
  const fromPlaywright = createRequire(nodeRequire.resolve('@axe-core/playwright'));
  const axe = fromPlaywright('axe-core') as {
    run: (node: Element, options?: unknown) => Promise<AxeResults>;
  };
  // jsdom 没有 canvas，也没有 Tailwind 计算样式。color-contrast 量不准，留给 Playwright axe。
  const results = await axe.run(root, { rules: { 'color-contrast': { enabled: false } } });
  return results.violations
    .filter((item) => item.impact === 'serious' || item.impact === 'critical')
    .map((item) => {
      const target = item.nodes[0]?.target?.map((part) => String(part)).join(' ') ?? '';
      return `${item.id} ${item.impact} ${target}`.trim();
    });
}

afterEach(() => cleanup());

describe('T46-02 顶栏头像', () => {
  it('有图：24px 圆形图片，alt 为昵称，顶栏没有昵称全文', async () => {
    const view = renderShell(profile({ nickname: '皇阿玛', avatar_url: AVATAR }), '今日问答 12/50');
    await view.ready();
    const avatar = await screen.findByTestId('topbar-nickname');
    expect(avatar.tagName).toBe('IMG');
    expect(avatar.getAttribute('src')).toBe(AVATAR);
    expect(avatar.getAttribute('alt')).toBe('皇阿玛');
    expect(avatar.getAttribute('width')).toBe('24');
    expect(avatar.getAttribute('height')).toBe('24');
    expect(avatar.className).toContain('h-6');
    expect(avatar.className).toContain('w-6');
    expect(avatar.className).toContain('shrink-0');
    expect(avatar.className).toContain('rounded-pill');
    expect(avatar.className).toContain('object-cover');
    expect(avatar.textContent).toBe('');
    const header = avatar.closest('header');
    expect(header?.textContent ?? '').toContain('今日问答 12/50');
    expect(header?.textContent ?? '').not.toContain('皇阿玛');
    expect(screen.getByTestId('user-menu').contains(avatar)).toBe(true);
    expect(await seriousOf(header ?? avatar)).toEqual([]);
  });

  it('无图：昵称首个码点，aria-label 为昵称，底 primary-soft、字 primary', async () => {
    const cases = [
      { nickname: '皇阿玛', initial: '皇' },
      { nickname: '🙂玛', initial: '🙂' },
      { nickname: '𠮷阿', initial: '𠮷' },
    ];
    for (const item of cases) {
      cleanup();
      const view = renderShell(profile({ nickname: item.nickname, avatar_url: null }));
      await view.ready();
      const avatar = await screen.findByTestId('topbar-nickname');
      expect(avatar.tagName).toBe('SPAN');
      expect(avatar.textContent).toBe(item.initial);
      expect(avatar.getAttribute('aria-label')).toBe(item.nickname);
      expect(avatar.getAttribute('role')).toBe('img');
      expect(screen.getByRole('img', { name: item.nickname })).toBe(avatar);
      expect(avatar.className).toContain('h-6');
      expect(avatar.className).toContain('w-6');
      expect(avatar.className).toContain('shrink-0');
      expect(avatar.className).toContain('rounded-pill');
      const classes = avatar.className.split(/\s+/);
      expect(classes).toContain('bg-primary-soft');
      expect(classes).toContain('text-primary');
      expect(classes).not.toContain('text-primary-deep');
      const header = avatar.closest('header');
      expect(header?.textContent ?? '').not.toContain(item.nickname);
      expect(await seriousOf(header ?? avatar)).toEqual([]);
    }
  });

  it('没有昵称时显示邮箱缩写', async () => {
    for (const nickname of [null, '', '   ']) {
      cleanup();
      const empty = renderShell(profile({ nickname, avatar_url: null }));
      await empty.ready();
      const chip = await screen.findByTestId('topbar-nickname');
      expect(chip.tagName).toBe('SPAN');
      expect(chip.textContent).toBe('DE');
      expect(chip.getAttribute('aria-label')).toBe('DE');
      expect(chip.getAttribute('role')).toBe('img');
      expect(screen.getByRole('img', { name: 'DE' })).toBe(chip);
      expect(chip.className).toContain('h-6');
      expect(chip.className).toContain('w-6');
      expect(chip.className).toContain('max-h-6');
      expect(chip.className).toContain('max-w-6');
      expect(chip.className).toContain('min-h-6');
      expect(chip.className).toContain('min-w-6');
      expect(chip.className).toContain('shrink-0');
      expect(chip.className).toContain('overflow-hidden');
      expect(chip.className).toContain('whitespace-nowrap');
      expect(chip.className).toContain('rounded-pill');
      expect(chip.className).toContain('leading-none');
      const classes = chip.className.split(/\s+/);
      expect(classes).toContain('bg-primary-soft');
      expect(classes).toContain('text-sm');
      expect(classes).toContain('text-primary');
      expect(classes).not.toContain('text-primary-deep');
      expect(chip.textContent?.length ?? 0).toBeLessThanOrEqual(2);
      const menu = screen.getByTestId('user-menu');
      expect(menu.className).toContain('min-h-11');
      expect(menu.className).toContain('min-w-11');
      expect(menu.getAttribute('aria-label')).toBe('用户菜单');
      expect(menu.contains(chip)).toBe(true);
      const header = chip.closest('header');
      expect(header?.textContent ?? '').toContain('DE');
      expect(header?.textContent ?? '').not.toContain('demo@example.com');
      expect(screen.queryByRole('img', { name: '头像' })).toBeNull();
      expect(await seriousOf(header ?? chip)).toEqual([]);

      cleanup();
      const pictured = renderShell(profile({ nickname, avatar_url: AVATAR }));
      await pictured.ready();
      const avatar = await screen.findByTestId('topbar-nickname');
      expect(avatar.tagName).toBe('IMG');
      expect(avatar.getAttribute('alt')).toBe('');
      expect(avatar.getAttribute('src')).toBe(AVATAR);
      expect(avatar.getAttribute('width')).toBe('24');
      expect(avatar.getAttribute('height')).toBe('24');
      expect(avatar.className).toContain('h-6');
      expect(avatar.className).toContain('w-6');
      expect(avatar.className).toContain('shrink-0');
      expect(avatar.className).toContain('rounded-pill');
      expect(avatar.className).toContain('object-cover');
      expect(avatar.textContent).toBe('');
      expect(screen.queryByText('DE')).toBeNull();
      expect(screen.getByTestId('user-menu').getAttribute('aria-label')).toBe('用户菜单');
      const picturedHeader = avatar.closest('header');
      expect(picturedHeader?.textContent ?? '').not.toContain('demo@example.com');
      expect(await seriousOf(picturedHeader ?? avatar)).toEqual([]);
    }
  });

  it('顶栏 360px 可换行，头像不引入会撑出屏的固定宽', async () => {
    setViewport(360);
    const view = renderShell(profile({ nickname: '皇阿玛', avatar_url: null }), '今日问答 12/50');
    await view.ready();
    const avatar = await screen.findByTestId('topbar-nickname');
    expect(avatar.className).toContain('h-6');
    expect(avatar.className).toContain('w-6');
    expect(avatar.className).toContain('shrink-0');
    const header = avatar.closest('header');
    expect(header?.className).toContain('min-w-0');
    expect(header?.className).toContain('flex-wrap');
    const slot = screen.getByTestId('user-menu').parentElement;
    expect(slot?.className).toContain('min-w-0');
    expect(slot?.className).toContain('flex-wrap');
    assertNoFixedWidth();
  });
});

describe('emailInitials', () => {
  it('qa-ux90-03 跳过连字符，取前两个字母', () => {
    expect(emailInitials('qa-ux90-03@example.com')).toBe('QA');
  });

  it('本地部分里的 . _ + 都跳过', () => {
    expect(emailInitials('q.a@example.com')).toBe('QA');
    expect(emailInitials('q_a@example.com')).toBe('QA');
    expect(emailInitials('q+a@example.com')).toBe('QA');
    expect(emailInitials('q.a_u+x-90@example.com')).toBe('QA');
  });

  it('不足两位就取一位', () => {
    expect(emailInitials('a@example.com')).toBe('A');
    expect(emailInitials('-a-@example.com')).toBe('A');
    expect(emailInitials('+@example.com')).toBe('');
  });

  it('数字计入缩写', () => {
    expect(emailInitials('12ab@example.com')).toBe('12');
    expect(emailInitials('9a@example.com')).toBe('9A');
    expect(emailInitials('a1@example.com')).toBe('A1');
  });

  it('小写输入得到大写缩写', () => {
    expect(emailInitials('mzjmz@example.com')).toBe('MZ');
    expect(emailInitials('demo@example.com')).toBe('DE');
    expect(emailInitials('ab@example.com')).toBe('AB');
  });
});
