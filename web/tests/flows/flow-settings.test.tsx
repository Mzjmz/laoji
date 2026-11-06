// @vitest-environment jsdom
/**
 * 设置主流程：改昵称、3MB 头像、额度与北京时间 0 点、子导航导出、协议与关于、退出回 P01。
 * 文案只用附录 F 已有 key。保存昵称后顶栏头像的可访问名称与账号页读同一份 profile。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  useEffect,
  useState,
  type AnchorHTMLAttributes,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import AboutPage from '@/app/settings/about/page';
import ExportPage from '@/app/settings/export/page';
import LegalPage from '@/app/settings/legal/page';
import LoginPage from '@/app/login/page';
import SettingsAccountPage from '@/app/settings/page';
import SettingsLayout from '@/app/settings/layout';
import { usePathname } from 'next/navigation';
import { t } from '@/lib/i18n';
import { server } from '@/mocks/node';
import { renderWithProviders } from '../components/render-with-providers';

const flow = vi.hoisted(() => {
  let path = '/settings';
  const listeners = new Set<() => void>();
  return {
    path: () => path,
    go(href: string) {
      const next = href.split('?')[0] || '/';
      path = next;
      listeners.forEach((fn) => fn());
    },
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    reset() {
      path = '/settings';
    },
  };
});

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  useParams: () => ({}),
  usePathname: () => {
    const [, bump] = useState(0);
    useEffect(() => flow.subscribe(() => bump((n) => n + 1)), []);
    return flow.path();
  },
  useRouter: () => ({
    push: (href: string) => flow.go(href),
    replace: (href: string) => flow.go(href),
    refresh: () => {},
    prefetch: () => undefined,
  }),
}));

vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    onClick,
    ...rest
  }: {
    href: string;
    children?: ReactNode;
    onClick?: (event: MouseEvent<HTMLAnchorElement>) => void;
  } & AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a
      href={href}
      {...rest}
      onClick={(event) => {
        onClick?.(event);
        if (event.defaultPrevented) return;
        event.preventDefault();
        flow.go(href);
      }}
    >
      {children}
    </a>
  ),
}));

const SAVED = '皇阿玛';
const NICK_KEY = 'profile.nickname_too_long';
const AVATAR_KEY = 'profile.avatar_too_large';
const OLD_AVATAR = 'https://cdn.example.test/avatar-old.png';
const SPACE_A = '11111111-1111-4111-8111-111111111111';
const SPACE_B = '22222222-2222-4222-8222-222222222222';
const EXPORT_ID = '33333333-3333-4333-8333-333333333333';
const DOWNLOAD = 'https://files.example.test/export/fictional.zip';
const BOUNDARY = Date.parse('2026-10-28T16:00:00.000Z');

const LIMIT = {
  qa_daily: 50,
  organize_daily: 30,
  jobprep_daily: 10,
  questions_daily: 5,
  ppt_daily: 3,
  export_daily: 5,
} as const;

type QuotaKeyName = keyof typeof LIMIT;
const CARD_KEYS = [
  'qa_daily',
  'organize_daily',
  'jobprep_daily',
  'questions_daily',
  'ppt_daily',
  'export_daily',
] as const;

let nickname = '老己';
const patches: string[] = [];
let avatarPosts = 0;
const exportPosts: unknown[] = [];

function quotaItems(used: number, reserved: number) {
  return (Object.keys(LIMIT) as QuotaKeyName[]).map((key) => {
    const limit = LIMIT[key];
    return {
      key,
      used,
      reserved,
      limit,
      remaining: Math.max(0, limit - used - reserved),
      warn80: false,
    };
  });
}

function quotaResponse(used: number, reserved: number) {
  const after = Date.now() >= BOUNDARY;
  return HttpResponse.json({
    date: after ? '2026-10-29' : '2026-10-28',
    reset_at: '2026-10-28T16:00:00.000Z',
    items: quotaItems(after ? 0 : used, after ? 0 : reserved),
  });
}

function SettingsFlow() {
  const path = usePathname() || '/settings';
  if (path === '/login') return <LoginPage />;
  if (path === '/terms' || path === '/privacy') return <main data-route={path} />;
  const page =
    path === '/settings/export' ? (
      <ExportPage />
    ) : path === '/settings/legal' ? (
      <LegalPage />
    ) : path === '/settings/about' ? (
      <AboutPage />
    ) : (
      <SettingsAccountPage />
    );
  return <SettingsLayout>{page}</SettingsLayout>;
}

function renderFlow() {
  flow.reset();
  return renderWithProviders(<SettingsFlow />);
}

async function accountReady() {
  await screen.findByRole('heading', { name: '账号' });
  const input = (await screen.findByRole('textbox', { name: '昵称' })) as HTMLInputElement;
  await waitFor(() => expect(input.value).toBe('老己'));
  return input;
}

function clickNav(name: string) {
  fireEvent.click(screen.getByRole('link', { name }));
}

beforeEach(() => {
  nickname = '老己';
  patches.length = 0;
  avatarPosts = 0;
  exportPosts.length = 0;
  flow.reset();
  server.use(
    http.get('*/api/v1/me', () =>
      HttpResponse.json({
        id: 'u1',
        email: 'demo@example.com',
        nickname,
        onboarded: true,
        avatar_url: OLD_AVATAR,
      }),
    ),
    http.patch('*/api/v1/me', async ({ request }) => {
      const body = (await request.json()) as { nickname?: string };
      if (body.nickname) {
        nickname = body.nickname;
        patches.push(body.nickname);
      }
      return HttpResponse.json({ id: 'u1', email: 'demo@example.com', nickname, onboarded: true });
    }),
    http.get('*/api/v1/quota', () => quotaResponse(1, 0)),
    http.post('*/api/v1/me/avatar', () => {
      avatarPosts += 1;
      return HttpResponse.json({ avatar_file_id: EXPORT_ID, avatar_url: OLD_AVATAR });
    }),
    http.get('*/api/v1/spaces', () =>
      HttpResponse.json([
        { id: SPACE_A, name: '算法笔记', entry_count: 5 },
        { id: SPACE_B, name: '空间乙', entry_count: 5 },
      ]),
    ),
    http.get('*/api/v1/entries', ({ request }) => {
      const spaceId = new URL(request.url).searchParams.get('space_id');
      const titles =
        spaceId === SPACE_A
          ? ['二分/查找']
          : Array.from({ length: 10 }, (_, index) => `条目${index + 1}`);
      return HttpResponse.json({
        items: titles.map((title) => ({ title })),
        next_cursor: null,
      });
    }),
    http.post('*/api/v1/exports', async ({ request }) => {
      exportPosts.push(await request.json());
      return HttpResponse.json(
        { id: EXPORT_ID, scope: 'all', status: 'queued', download_url: null, expires_at: null },
        { status: 202 },
      );
    }),
    http.get('*/api/v1/exports/:exportId', () =>
      HttpResponse.json({
        id: EXPORT_ID,
        scope: 'all',
        status: 'succeeded',
        download_url: DOWNLOAD,
        expires_at: '2026-10-29T02:00:00.000Z',
      }),
    ),
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('设置主流程', () => {
  it('AC-15-4 昵称 21 个字提示 profile.nickname_too_long，保存合法昵称后输入框仍是新昵称', async () => {
    renderFlow();
    const input = await accountReady();
    fireEvent.change(input, { target: { value: '名'.repeat(21) } });
    fireEvent.click(screen.getByTestId('save-nickname'));
    const alert = document.querySelector(`[data-copy-key="${NICK_KEY}"]`);
    expect(alert?.textContent).toBe(t(NICK_KEY));
    expect(patches).toEqual([]);
    fireEvent.change(input, { target: { value: SAVED } });
    fireEvent.click(screen.getByTestId('save-nickname'));
    await waitFor(() => expect(patches).toEqual([SAVED]));
    expect(input.value).toBe(SAVED);
    expect(document.querySelector(`[data-copy-key="${NICK_KEY}"]`)).toBeNull();
  });

  it('修改昵称后顶栏同步新昵称', async () => {
    renderFlow();
    const input = await accountReady();
    fireEvent.change(input, { target: { value: SAVED } });
    fireEvent.click(screen.getByTestId('save-nickname'));
    await waitFor(() => expect(patches).toEqual([SAVED]));
    clickNav('关于老己');
    await screen.findByRole('heading', { name: '关于老己' });
    clickNav('账号与用量');
    const again = (await screen.findByRole('textbox', { name: '昵称' })) as HTMLInputElement;
    await waitFor(() => expect(again.value).not.toBe(''));
    const avatar = await screen.findByTestId('topbar-nickname');
    await waitFor(() => expect(avatar.getAttribute('alt')).toBe(SAVED));
    expect({ field: again.value, topbarName: avatar.getAttribute('alt') }).toEqual({
      field: SAVED,
      topbarName: SAVED,
    });
  });

  it('AC-15-1 上传 3MB 头像提示 profile.avatar_too_large，且不上传', async () => {
    renderFlow();
    await accountReady();
    const img = await screen.findByTestId('settings-avatar');
    expect(img.getAttribute('src')).toBe(OLD_AVATAR);
    const file = new File([new Uint8Array(3 * 1024 * 1024)], 'a.png', { type: 'image/png' });
    fireEvent.change(screen.getByTestId('upload-input'), { target: { files: [file] } });
    const alert = await waitFor(() => {
      const node = document.querySelector(`[data-copy-key="${AVATAR_KEY}"]`);
      expect(node).not.toBeNull();
      return node;
    });
    expect(alert?.textContent).toBe(t(AVATAR_KEY));
    expect(avatarPosts).toBe(0);
    expect(img.getAttribute('src')).toBe(OLD_AVATAR);
  });

  it('AC-15-3 额度卡六项为剩余/上限，导出仍可进入，跨过北京时间 0 点后已用归零', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(BOUNDARY - 1000));
    renderFlow();
    await accountReady();
    expect((await screen.findByTestId('quota-reset')).textContent).toContain(
      '每天 0 点（北京时间）重置',
    );
    expect(document.querySelectorAll('[data-quota-row]')).toHaveLength(CARD_KEYS.length);
    for (const key of CARD_KEYS) {
      const row = document.querySelector(`[data-quota-row="${key}"]`);
      expect(row?.getAttribute('data-used')).toBe('1');
      expect(row?.getAttribute('data-limit')).toBe(String(LIMIT[key]));
      expect(row?.textContent).toContain(`${LIMIT[key] - 1} / ${LIMIT[key]}`);
    }
    expect(screen.getByRole('link', { name: '导出' }).getAttribute('href')).toBe(
      '/settings/export',
    );
    vi.setSystemTime(new Date(BOUNDARY));
    fireEvent(window, new Event('focus'));
    await waitFor(() => {
      expect(document.querySelector('[data-quota-row="qa_daily"]')?.getAttribute('data-used')).toBe(
        '0',
      );
    });
    for (const key of CARD_KEYS) {
      expect(document.querySelector(`[data-quota-row="${key}"]`)?.textContent).toContain(
        `${LIMIT[key]} / ${LIMIT[key]}`,
      );
    }
  });

  it('AC-14-1 子导航进入数据导出，导出全部后出现下载链接', async () => {
    renderFlow();
    await accountReady();
    clickNav('数据导出');
    await screen.findByRole('heading', { name: '数据导出' });
    const button = (await screen.findByRole('button', { name: '导出' })) as HTMLButtonElement;
    await waitFor(() => expect(button.disabled).toBe(false));
    expect(screen.getByRole('radio', { name: '全部' })).toBeTruthy();
    fireEvent.click(button);
    await waitFor(() => expect(exportPosts).toEqual([{ scope: 'all' }]));
    expect((await screen.findByRole('link', { name: '下载' })).getAttribute('href')).toBe(DOWNLOAD);
  });

  it('AC-14-2 标题含「/」的条目所在空间可以开始导出', async () => {
    renderFlow();
    await accountReady();
    clickNav('数据导出');
    await screen.findByRole('heading', { name: '数据导出' });
    fireEvent.click(await screen.findByRole('radio', { name: '指定空间' }));
    const button = (await screen.findByRole('button', { name: '导出' })) as HTMLButtonElement;
    await waitFor(() => expect(button.disabled).toBe(false));
    expect((screen.getByRole('combobox', { name: '空间' }) as HTMLSelectElement).value).toBe(
      SPACE_A,
    );
    fireEvent.click(button);
    await waitFor(() => expect(exportPosts).toEqual([{ scope: 'space', space_id: SPACE_A }]));
  });

  it('协议与关于页可以从设置子导航打开', async () => {
    renderFlow();
    await accountReady();
    clickNav('协议与隐私');
    expect(await screen.findByRole('heading', { name: '协议与隐私' })).toBeTruthy();
    expect(screen.getByRole('link', { name: '用户协议' }).getAttribute('href')).toBe('/terms');
    expect(screen.getByRole('link', { name: '隐私政策' }).getAttribute('href')).toBe('/privacy');
    clickNav('关于老己');
    expect(await screen.findByRole('heading', { name: '关于老己' })).toBeTruthy();
    expect(screen.getByText('遇见自己，爱你老己')).toBeTruthy();
    clickNav('协议与隐私');
    fireEvent.click(await screen.findByRole('link', { name: '用户协议' }));
    expect(flow.path()).toBe('/terms');
    expect(document.querySelector('main')?.getAttribute('data-route')).toBe('/terms');
  });

  it('AC-15-2 退出登录回到 P01，注销只有邮件说明', async () => {
    renderFlow();
    await accountReady();
    const note = document.querySelector('[data-copy-key="profile.delete_by_email"]');
    expect(note?.textContent).toContain('7 个工作日');
    expect(note?.closest('section')?.querySelector('button, [role="button"]')).toBeNull();
    expect(screen.queryByRole('button', { name: '注销账号' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '退出登录' }));
    const dialog = await screen.findByRole('dialog', { name: '退出登录' });
    fireEvent.click(within(dialog).getByRole('button', { name: '退出登录' }));
    await waitFor(() => expect(flow.path()).toBe('/login'));
    expect(document.querySelector('[data-page="P01"]')).not.toBeNull();
    expect(screen.getByRole('heading', { name: '遇见自己，爱你老己' })).toBeTruthy();
  });
});
