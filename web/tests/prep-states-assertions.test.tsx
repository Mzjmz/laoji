// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LoginScreen } from '@/app/login/_components/LoginScreen';
import PrepStatesPage from '@/app/prep/states/page';
import QuestionsPage from '@/app/prep/questions/page';
import { PrepApp } from '@/components/prep/PrepApp';
import { PREP_CELL_IDS, PrepStateBoard, type PrepCellId } from '@/components/prep/StateCells';
import { ToastProvider } from '@/components/ui/Toast';
import { POSE_ASSET } from '@/components/ui/Xiaoji';
import { makeQueryClient } from '@/lib/api/hooks';
import { COPY, ERROR_TABLE, type CopyKey } from '@/lib/generated/error-map';
import { t } from '@/lib/i18n';
import {
  BANNED_ARBITRARY_COLOR,
  BANNED_FONT_CLASS,
  BANNED_PALETTE_COLOR,
  BANNED_RADIUS_CLASS,
  FONT_SIZE_CLASS,
  RADIUS_CLASS,
} from './ui-rules.config';

const replace = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({
  usePathname: () => '/prep',
  useRouter: () => ({ replace, push: () => {}, refresh: () => {} }),
  useSearchParams: () => new URLSearchParams(),
  redirect: (url: string) => {
    const err = new Error('NEXT_REDIRECT');
    (err as Error & { digest: string }).digest = `NEXT_REDIRECT;replace;${url};307;`;
    throw err;
  },
}));
vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...rest
  }: { href: string; children?: ReactNode } & React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

afterEach(() => cleanup());

type PoseExpect = 'none' | 'think' | 'happy' | 'empty' | 'mini';
type CellSpec = {
  id: PrepCellId;
  keys: CopyKey[];
  vars?: Record<string, string | number>;
  pose: PoseExpect;
  noMascot: boolean;
};

const CELLS: CellSpec[] = [
  { id: 'S30', keys: ['prep.no_card'], pose: 'empty', noMascot: false },
  {
    id: 'S36',
    keys: ['quota.exhausted'],
    vars: { 功能: '岗位解析' },
    pose: 'none',
    noMascot: true,
  },
  {
    id: 'J1',
    keys: ['prep.match_no_resume', 'prep.upload_resume_cta'],
    pose: 'none',
    noMascot: true,
  },
  { id: 'J2', keys: ['prep.match_guide'], pose: 'none', noMascot: true },
  { id: 'J3', keys: ['prep.q_generic'], pose: 'none', noMascot: false },
  { id: 'J4', keys: ['prep.generating'], pose: 'think', noMascot: false },
  { id: 'J5', keys: ['prep.failed'], pose: 'none', noMascot: true },
  { id: 'J6', keys: ['prep.jd_too_short', 'prep.self_intro_limit'], pose: 'none', noMascot: true },
  { id: 'J7', keys: ['prep.match_high'], pose: 'happy', noMascot: false },
  { id: 'J8', keys: ['prep.too_fast'], pose: 'none', noMascot: true },
  { id: 'J9', keys: [], pose: 'none', noMascot: false },
  { id: 'J10', keys: ['prep.step_failed'], pose: 'none', noMascot: true },
  { id: 'J11', keys: ['prep.upload_hint'], pose: 'none', noMascot: false },
  { id: 'J12', keys: ['prep.match_low_conf'], pose: 'none', noMascot: true },
  { id: 'J13', keys: ['prep.cross_border'], pose: 'none', noMascot: true },
  {
    id: 'J14',
    keys: ['prep.resume_redact_failed', 'prep.match_no_resume'],
    pose: 'none',
    noMascot: true,
  },
  { id: 'J15', keys: ['prep.job_cards_full'], pose: 'none', noMascot: true },
  { id: 'J16a', keys: ['prep.retry_limit_card'], pose: 'none', noMascot: true },
  { id: 'J16b', keys: ['prep.retry_limit_user'], pose: 'none', noMascot: true },
  { id: 'J17', keys: ['prep.resume_pending'], pose: 'none', noMascot: true },
  { id: 'J18', keys: ['prep.delete_card_confirm'], pose: 'none', noMascot: true },
  { id: 'J19a', keys: ['prep.resume_updated'], pose: 'none', noMascot: false },
  { id: 'J19b', keys: ['prep.resume_updated_free'], pose: 'none', noMascot: false },
  { id: 'J20', keys: ['prep.card_deleted', 'prep.card_deleted'], pose: 'none', noMascot: false },
  { id: 'J21', keys: ['prep.resume_parse_failed'], pose: 'none', noMascot: true },
  { id: 'J22', keys: ['prep.resume_delete_confirm'], pose: 'none', noMascot: true },
  { id: 'J23', keys: ['prep.retry_expired'], pose: 'none', noMascot: true },
  { id: 'J24', keys: ['prep.task_in_progress'], pose: 'none', noMascot: true },
  { id: 'J25', keys: ['prep.regenerate_confirm'], pose: 'none', noMascot: true },
  {
    id: 'J26',
    keys: ['prep.resume_upload_disabled', 'prep.match_no_resume', 'prep.upload_resume_cta'],
    pose: 'none',
    noMascot: true,
  },
];

function board() {
  return render(<PrepStateBoard />);
}
function el(id: PrepCellId) {
  const node = document.querySelector(`[data-cell="${id}"]`);
  expect(node, id).toBeTruthy();
  return node as HTMLElement;
}
function banned(cls: string) {
  expect(cls, cls).not.toMatch(BANNED_FONT_CLASS);
  expect(cls, cls).not.toMatch(BANNED_RADIUS_CLASS);
  expect(cls, cls).not.toMatch(BANNED_ARBITRARY_COLOR);
  expect(cls, cls).not.toMatch(BANNED_PALETTE_COLOR);
  for (const token of cls.split(/\s+/)) {
    if (token in FONT_SIZE_CLASS || /^text-(xs|sm|base|title)$/.test(token)) {
      expect(FONT_SIZE_CLASS[token], token).toBeDefined();
    }
    if (token === 'rounded' || token.startsWith('rounded-')) {
      expect(RADIUS_CLASS[token], token).toBeDefined();
    }
  }
}
function assertTokenClasses(root: Element) {
  const nodes = [root, ...root.querySelectorAll('*')];
  for (const node of nodes) {
    if (node instanceof HTMLElement) banned(node.className);
  }
}

describe('prep-states 30 格结构', () => {
  it('路由渲染 30 格，顺序为 S30/S36/J1–J26', () => {
    render(<PrepStatesPage />);
    const cells = screen.getAllByTestId('prep-cell');
    expect(cells).toHaveLength(30);
    expect(cells.map((c) => c.getAttribute('data-cell'))).toEqual([...PREP_CELL_IDS]);
    expect(CELLS.map((c) => c.id)).toEqual([...PREP_CELL_IDS]);
  });

  it.each(CELLS)('$id copy key 与附录 F 逐字一致', ({ id, keys, vars }) => {
    board();
    const root = el(id);
    const nodes = [...root.querySelectorAll('[data-copy-key]')];
    expect(nodes.map((n) => n.getAttribute('data-copy-key'))).toEqual(keys);
    for (const key of keys) {
      expect(COPY[key], key).toBeTruthy();
      const node = root.querySelector(`[data-copy-key="${key}"]`);
      expect(node?.textContent).toBe(t(key, vars));
    }
  });

  it('错误码表覆盖失败格的 copy key（J14 简历脱敏失败）', () => {
    const mapped = new Set<string>(ERROR_TABLE.flatMap((row) => row.keys));
    const failIds = [
      'J5',
      'J6',
      'J8',
      'J14',
      'J15',
      'J16a',
      'J16b',
      'J21',
      'J23',
      'J24',
      'J26',
      'S36',
    ] as const;
    for (const id of failIds) {
      const spec = CELLS.find((c) => c.id === id)!;
      expect(
        spec.keys.some((k) => mapped.has(k)),
        id,
      ).toBe(true);
    }
  });

  it.each(CELLS.filter((c) => c.id !== 'S30'))(
    'AC-V-1 $id data-pose / data-role',
    ({ id, pose }) => {
      board();
      const img = el(id).querySelector('img');
      if (pose === 'none') {
        expect(el(id).querySelector('[data-pose],[data-role]')).toBeNull();
        return;
      }
      expect(img).toBeTruthy();
      if (pose === 'mini') {
        expect(img!.getAttribute('data-role')).toBe('mini');
        expect(img!.hasAttribute('data-pose')).toBe(false);
        return;
      }
      expect(img!.getAttribute('data-pose')).toBe(pose);
      expect(img!.getAttribute('src')).toBe(POSE_ASSET[pose]);
    },
  );

  it('AC-V-1 无岗位卡 S30 的 data-pose 应为 empty', () => {
    board();
    expect(el('S30').querySelector('img')?.getAttribute('data-pose')).toBe('empty');
  });

  it('AC-09-24 失败态与引导态不渲染小己', () => {
    board();
    for (const spec of CELLS.filter((c) => c.noMascot)) {
      const root = el(spec.id);
      expect(root.querySelector('[data-pose],[data-role]'), spec.id).toBeNull();
      expect(root.querySelector('img[src*="xj-mini"]'), spec.id).toBeNull();
      expect(root.querySelector('img[alt="小己"]'), spec.id).toBeNull();
      expect(within(root).queryByRole('img', { name: '小己' }), spec.id).toBeNull();
    }
    const j13 = el('J13');
    expect(j13.querySelector('img[src*="xj-mini"]')).toBeNull();
    expect(j13.querySelector('img[alt="小己"]')).toBeNull();
    expect(within(j13).queryByRole('img', { name: '小己' })).toBeNull();
  });

  it('J4 与 J17 各有三颗加载珠', () => {
    board();
    for (const id of ['J4', 'J17'] as const) {
      const beads = el(id).querySelectorAll('[data-bead]');
      expect(beads, id).toHaveLength(3);
      expect(
        [...beads].map((node) => node.getAttribute('data-bead')),
        id,
      ).toEqual(['blue', 'pink', 'orange']);
      expect(el(id).querySelector('[data-loading-dots]'), id).toBeTruthy();
    }
  });

  it('字号/圆角/颜色只用 token 类', () => {
    const view = render(<PrepStatesPage />);
    assertTokenClasses(view.container);
  });
});

function btn(root: HTMLElement, name: string | RegExp) {
  return within(root).getByRole('button', { name }) as HTMLButtonElement;
}

describe('prep-states 按钮态（状态板对照 design）', () => {
  it('AC-09-10a S36 生成岗位解析按钮置灰', () => {
    board();
    expect(btn(el('S36'), /生成/).disabled).toBe(true);
  });
  it('AC-09-11 J8 重新生成按钮置灰', () => {
    board();
    expect(btn(el('J8'), '重新生成').disabled).toBe(true);
  });
  it('AC-09-23 J10 文案 prep.step_failed、进度 0%、无小己', () => {
    board();
    const root = el('J10');
    expect(root.querySelector('[data-copy-key="prep.step_failed"]')?.textContent).toBe(
      t('prep.step_failed'),
    );
    expect(root.textContent).toContain('0%');
    expect(root.querySelector('img')).toBeNull();
  });
  it('AC-09-23 J10 重试此步为可用按钮', () => {
    board();
    expect(btn(el('J10'), '重试此步').disabled).toBe(false);
  });
  it('AC-09-36 J15 新建岗位卡按钮置灰', () => {
    board();
    expect(btn(el('J15'), '新建岗位卡').disabled).toBe(true);
  });
  it('AC-09-25 J16a 重试此步置灰且重新生成可用', () => {
    board();
    const root = el('J16a');
    expect(btn(root, /重试此步/).disabled).toBe(true);
    expect(btn(root, '重新生成').disabled).toBe(false);
  });
  it('AC-09-43 J16b 重试此步置灰且重新生成可用', () => {
    board();
    const root = el('J16b');
    expect(btn(root, /重试此步/).disabled).toBe(true);
    expect(btn(root, '重新生成').disabled).toBe(false);
  });
  it('AC-09-51 J24 重试此步与重新生成均置灰', () => {
    board();
    const root = el('J24');
    expect(btn(root, '重试此步').disabled).toBe(true);
    expect(btn(root, '重新生成').disabled).toBe(true);
  });
  it('AC-09-53 J25 文案 prep.regenerate_confirm 且无小己', () => {
    board();
    const root = el('J25');
    expect(root.querySelector('[data-copy-key="prep.regenerate_confirm"]')?.textContent).toBe(
      t('prep.regenerate_confirm'),
    );
    expect(root.querySelector('img')).toBeNull();
  });
  it('AC-09-53 J25 取消与确认为可用按钮', () => {
    board();
    const root = el('J25');
    expect(btn(root, '取消').disabled).toBe(false);
    expect(btn(root, '确认').disabled).toBe(false);
  });
});

describe('AC-09-12 五步灰态', () => {
  function view(ui: ReactElement) {
    return render(
      <QueryClientProvider client={makeQueryClient()}>
        <ToastProvider>{ui}</ToastProvider>
      </QueryClientProvider>,
    );
  }
  it('③④⑤及②灰态标即将开放、不可点、无「二期」', async () => {
    view(<PrepApp pollMs={20} />);
    await screen.findByTestId('prep-app');
    const row = await screen.findByTestId('steps-locked');
    expect(row.getAttribute('aria-disabled')).toBe('true');
    expect(row.getAttribute('data-copy-key')).toBe('prep.steps_locked');
    expect(row.textContent).toBe(t('prep.steps_locked'));
    expect(screen.queryByTestId('step-2')).toBeNull();
    expect(screen.queryByTestId('step-3')).toBeNull();
    expect(document.body.textContent).not.toContain('二期');
    expect(document.body.textContent).not.toContain('清单都 ready');
  });
  it('直接访问 prep-03 路由在押题开关关闭时重定向到 /prep', async () => {
    replace.mockClear();
    view(<QuestionsPage />);
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/prep'));
    expect(screen.queryByTestId('questions-panel')).toBeNull();
  });
});

describe('AC-01-1 AC-02-1 登录页规则', () => {
  function openLogin() {
    return render(
      <QueryClientProvider client={makeQueryClient()}>
        <ToastProvider>
          <LoginScreen />
        </ToastProvider>
      </QueryClientProvider>,
    );
  }

  it('邮箱为主要入口', () => {
    openLogin();
    const email = screen.getByTestId('email-login');
    const wechat = screen.getByTestId('wechat-login');
    const buttons = screen.getAllByRole('button');
    expect(email.tagName).toBe('BUTTON');
    expect(email.textContent).toContain('邮箱登录');
    expect(email.className).toContain('bg-primary');
    expect(email.className).toContain('shadow-emboss-primary');
    expect((email as HTMLButtonElement).disabled).toBe(false);
    expect(wechat.className).not.toContain('bg-primary');
    expect(wechat.className).toContain('shadow-emboss-raised');
    expect(buttons.findIndex((b) => b === email)).toBeLessThan(
      buttons.findIndex((b) => b === wechat),
    );
    expect(document.querySelector('[data-page="P01"]')).not.toBeNull();
  });

  it('微信登录显示「即将开放」', () => {
    openLogin();
    const wechat = screen.getByTestId('wechat-login');
    expect(wechat.tagName).toBe('BUTTON');
    expect(wechat.textContent).toContain('微信登录');
    const badge = within(wechat).getByText(t('prep.coming_soon'));
    expect(badge.textContent).toBe('即将开放');
    expect(badge.closest('[data-testid="wechat-login"]')).toBe(wechat);
    expect(COPY['auth.wechat_soon']).toContain('即将开放');
  });

  it('协议勾选默认未勾', () => {
    openLogin();
    const terms = screen.getByTestId('terms') as HTMLInputElement;
    expect(terms.tagName).toBe('INPUT');
    expect(terms.type).toBe('checkbox');
    expect(terms.checked).toBe(false);
    expect(terms.closest('label')?.textContent).toContain('用户协议');
    expect(document.querySelector('[data-copy-key="auth.terms_required"]')).toBeNull();
  });
});
