// @vitest-environment jsdom
/**
 * AC-15-1。设置页头像：超过 2MB 本地拦截；刚好 2MB 上传并绑定；
 * 服务端 413 用同一文案；绑定成功后才换头像。
 * 文案只用附录 F 的 profile.avatar_too_large。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '@/mocks/node';
import { t } from '@/lib/i18n';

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
import { renderWithProviders } from './render-with-providers';

const TWO = 2 * 1024 * 1024;
const KEY = 'profile.avatar_too_large' as const;
const TEXT = t(KEY);
const FILE_ID = '00000000-0000-4000-8000-0000000000aa';
const OLD = 'https://cdn.example/avatar-old.png';
const NEXT = 'https://cdn.example/avatar-new.png';

const ME = {
  id: 'u1',
  email: 'demo@example.com',
  nickname: '老己',
  onboarded: true,
  avatar_file_id: null as string | null,
  avatar_url: OLD,
};

let posts = 0;
let patches = 0;
let uploadedSize = -1;
let patchedId = '';
let uploadHead = '';
/** 非空时 PATCH /me 停在这里，用来断言成功前不换头像。 */
let holdPatch: Promise<void> | null = null;

function imageFile(bytes: number, name = 'a.png') {
  return new File([new Uint8Array(bytes)], name, { type: 'image/png' });
}

function renderPage() {
  return renderWithProviders(<SettingsPage />);
}

async function ready() {
  await screen.findByRole('heading', { name: '账号' });
  await screen.findByDisplayValue('老己');
  await screen.findByTestId('upload-input');
  return screen.getByTestId('settings-avatar');
}

function pick(file: File) {
  fireEvent.change(screen.getByTestId('upload-input'), { target: { files: [file] } });
}

beforeEach(() => {
  posts = 0;
  patches = 0;
  uploadedSize = -1;
  patchedId = '';
  uploadHead = '';
  holdPatch = null;
  server.use(
    http.get('*/api/v1/me', () => HttpResponse.json(ME)),
    http.post('*/api/v1/me/avatar', async ({ request }) => {
      // 只核对字段名。jsdom 把 File 收成空的 filename="blob"，字节数不在正文里。
      const buf = new Uint8Array(await request.arrayBuffer());
      posts += 1;
      uploadedSize = buf.byteLength;
      uploadHead = `${request.headers.get('content-type') ?? ''}\n${new TextDecoder().decode(buf.subarray(0, 240))}`;
      return HttpResponse.json({ avatar_file_id: FILE_ID, avatar_url: NEXT });
    }),
    http.patch('*/api/v1/me', async ({ request }) => {
      if (holdPatch) await holdPatch;
      const body = (await request.json()) as { avatar_file_id?: string };
      patchedId = body.avatar_file_id ?? '';
      patches += 1;
      return HttpResponse.json({ ...ME, avatar_file_id: patchedId, avatar_url: NEXT });
    }),
  );
});

afterEach(() => {
  cleanup();
});

describe('AC-15-1 设置页头像', () => {
  it('AC-15-1 上传 3MB 头像时本地提示 profile.avatar_too_large，且不发请求', async () => {
    renderPage();
    const img = await ready();
    pick(imageFile(3 * 1024 * 1024));
    const alert = await screen.findByRole('alert');
    expect(alert.getAttribute('data-copy-key')).toBe(KEY);
    expect(alert.textContent).toBe(TEXT);
    expect(posts).toBe(0);
    expect(patches).toBe(0);
    expect(img.getAttribute('src')).toBe(OLD);
  });

  it('AC-15-1 超过 2MB 一字节时本地提示 profile.avatar_too_large，且不发请求', async () => {
    renderPage();
    const img = await ready();
    pick(imageFile(TWO + 1));
    const alert = await screen.findByRole('alert');
    expect(alert.getAttribute('data-copy-key')).toBe(KEY);
    expect(alert.textContent).toBe(TEXT);
    expect(posts).toBe(0);
    expect(patches).toBe(0);
    expect(img.getAttribute('src')).toBe(OLD);
  });

  it('AC-15-1 刚好 2MB 的头像会上传并绑定，不提示 profile.avatar_too_large', async () => {
    renderPage();
    await ready();
    pick(imageFile(TWO));
    await waitFor(() => {
      expect(posts).toBe(1);
      expect(patches).toBe(1);
    });
    expect(uploadHead).toContain('multipart/form-data');
    expect(uploadHead).toContain('name="file"');
    expect(uploadedSize).toBeGreaterThan(0);
    expect(patchedId).toBe(FILE_ID);
    expect(document.querySelector(`[data-copy-key="${KEY}"]`)).toBeNull();
    expect(screen.queryByText(TEXT)).toBeNull();
  });

  it('AC-15-1 服务端 413 时提示 profile.avatar_too_large，且不替换头像', async () => {
    server.use(
      http.post('*/api/v1/me/avatar', () => {
        posts += 1;
        return HttpResponse.json(
          {
            code: 'PAYLOAD_TOO_LARGE',
            message: TEXT,
            details: { field: 'file', reason: 'too_large' },
          },
          { status: 413 },
        );
      }),
    );
    renderPage();
    const img = await ready();
    pick(imageFile(1024));
    const alert = await screen.findByRole('alert');
    expect(alert.getAttribute('data-copy-key')).toBe(KEY);
    expect(alert.textContent).toBe(TEXT);
    expect(posts).toBe(1);
    expect(patches).toBe(0);
    expect(img.getAttribute('src')).toBe(OLD);
  });

  it('AC-15-1 绑定成功后头像换成新的签名 URL，成功前仍是旧头像', async () => {
    let release!: () => void;
    holdPatch = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      renderPage();
      const img = await ready();
      expect(img.getAttribute('src')).toBe(OLD);
      pick(imageFile(1024, 'ok.png'));
      await waitFor(() => expect(posts).toBe(1));
      expect(patches).toBe(0);
      expect(img.getAttribute('src')).toBe(OLD);
      release();
      await waitFor(() => expect(img.getAttribute('src')).toBe(NEXT));
      expect(patches).toBe(1);
      expect(patchedId).toBe(FILE_ID);
      expect(document.querySelector(`[data-copy-key="${KEY}"]`)).toBeNull();
    } finally {
      release();
    }
  });

  it('上传遇到 TypeError 或断网时显示 common.error，旧头像还在', async () => {
    const cases: Array<{ name: string; respond: () => Response }> = [
      { name: 'HttpResponse.error', respond: () => HttpResponse.error() },
      {
        name: 'TypeError',
        respond: () => {
          throw new TypeError('offline');
        },
      },
    ];
    for (const item of cases) {
      cleanup();
      posts = 0;
      patches = 0;
      server.use(
        http.post('*/api/v1/me/avatar', () => {
          posts += 1;
          return item.respond();
        }),
      );
      renderPage();
      const img = await ready();
      pick(imageFile(1024, 'net.png'));
      const alert = await screen.findByRole('alert');
      expect(alert.getAttribute('data-copy-key'), item.name).toBe('common.error');
      expect(alert.textContent, item.name).toBe(t('common.error'));
      expect(posts, item.name).toBe(1);
      expect(patches, item.name).toBe(0);
      expect(img.getAttribute('src'), item.name).toBe(OLD);
      expect(document.querySelector(`[data-copy-key="${KEY}"]`), item.name).toBeNull();
    }
  });

  it('AC-15-1 超过 10MB 的头像仍应提示 profile.avatar_too_large', async () => {
    renderPage();
    const img = await ready();
    pick(imageFile(10 * 1024 * 1024 + 1, 'big.png'));
    const alert = await screen.findByRole('alert');
    expect(alert.getAttribute('data-copy-key')).toBe(KEY);
    expect(alert.textContent).toBe(TEXT);
    expect(posts).toBe(0);
    expect(patches).toBe(0);
    expect(img.getAttribute('src')).toBe(OLD);
    expect(document.querySelector('[data-copy-key="upload.too_large"]')).toBeNull();
  });
});
