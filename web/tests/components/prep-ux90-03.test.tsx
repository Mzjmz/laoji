// @vitest-environment jsdom
/**
 * UX90-03：页签无 1a/1c、未开放步骤折一行、进度整句、菜单不压新建卡、
 * 详情铺满、标题旁无配额、生成中只一处。
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useEffect, type ReactElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { menuBox } from '@/components/prep/CardColumn';
import { CARD_KEY } from '@/components/prep/model';
import { PrepApp } from '@/components/prep/PrepApp';
import { ToastProvider, useToast } from '@/components/ui/Toast';
import { makeQueryClient } from '@/lib/api/hooks';
import { registerErrorSink } from '@/lib/errors';
import { t } from '@/lib/i18n';
import { mockPrep } from '@/mocks/fe-a-prep';

vi.mock('next/navigation', () => ({
  usePathname: () => '/prep',
  useRouter: () => ({ replace: () => {}, push: () => {}, refresh: () => {} }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children?: ReactNode;
  } & React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

function renderApp(ui: ReactElement) {
  const qc = makeQueryClient();
  function Sink() {
    const toast = useToast();
    useEffect(() => {
      registerErrorSink({
        toast: (text, key) => toast(text, key),
        toLogin: () => {},
      });
    }, [toast]);
    return null;
  }
  return render(
    <QueryClientProvider client={qc}>
      <ToastProvider>
        <Sink />
        {ui}
      </ToastProvider>
    </QueryClientProvider>,
  );
}

/** 最后一张卡的「…」若向下展开会压住新建岗位卡。顶栏下缘 56。 */
const MENU_BUTTON = new DOMRect(260, 420, 32, 24);
const NEW_CARD = new DOMRect(16, 500, 284, 40);
const HEADER = new DOMRect(0, 0, 1280, 56);
const MENU_SIZE = new DOMRect(0, 0, 120, 80);

function installMenuRects() {
  const real = HTMLElement.prototype.getBoundingClientRect;
  return vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    const id = this.getAttribute('data-testid') ?? '';
    if (id === 'new-card') return NEW_CARD;
    if (id.startsWith('card-menu-')) return MENU_SIZE;
    if (id.startsWith('menu-')) return MENU_BUTTON;
    if (this.tagName === 'HEADER') return HEADER;
    return real.call(this);
  });
}

function overlapsNewCard(menu: HTMLElement) {
  const top = Number.parseFloat(menu.style.top);
  const left = Number.parseFloat(menu.style.left);
  const bottom = top + MENU_SIZE.height;
  const right = left + MENU_SIZE.width;
  return (
    left < NEW_CARD.right && right > NEW_CARD.left && top < NEW_CARD.bottom && bottom > NEW_CARD.top
  );
}

beforeEach(() => {
  sessionStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  registerErrorSink({ toast: () => {}, toLogin: () => {} });
});

describe('menuBox', () => {
  it('不重叠时贴着按钮下缘', () => {
    expect(
      menuBox({
        button: { top: 100, bottom: 124, right: 200 },
        menuHeight: 80,
        newCard: { top: 400, bottom: 440, left: 16, right: 300 },
        topLimit: 56,
      }),
    ).toEqual({ top: 124, left: 80, placement: 'below' });
  });

  it('会压住新建岗位卡时向上翻，右缘仍对齐', () => {
    expect(
      menuBox({
        button: { top: MENU_BUTTON.top, bottom: MENU_BUTTON.bottom, right: MENU_BUTTON.right },
        menuHeight: MENU_SIZE.height,
        newCard: {
          top: NEW_CARD.top,
          bottom: NEW_CARD.bottom,
          left: NEW_CARD.left,
          right: NEW_CARD.right,
        },
        topLimit: HEADER.bottom,
      }),
    ).toEqual({ top: 340, left: 172, placement: 'above' });
  });

  it('向上会进入顶栏时停在顶栏下缘', () => {
    const box = menuBox({
      button: { top: 60, bottom: 84, right: 200 },
      menuHeight: 80,
      newCard: { top: 90, bottom: 200, left: 0, right: 400 },
      topLimit: 56,
    });
    expect(box.top).toBe(56);
    expect(box.left).toBe(80);
    expect(box.placement).toBe('above');
  });
});

describe('UX90-03 面试准备页', () => {
  it('页签只有岗位拆解和简历匹配度，未开放步骤折一行，刷新后还在', async () => {
    const card = mockPrep.seed({
      title: '数据开发',
      phase: 'done',
      analyze_status: 'ready',
      progress: 50,
    });
    sessionStorage.setItem(CARD_KEY, card.id!);
    const first = renderApp(<PrepApp pollMs={60_000} />);
    expect((await screen.findByTestId('tab-analysis')).textContent).toBe('岗位拆解');
    expect(screen.getByTestId('tab-match').textContent).toBe('简历匹配度');
    expect(screen.getByTestId('card-stage').textContent).not.toContain('1a');
    expect(screen.getByTestId('card-stage').textContent).not.toContain('1c');
    expect(screen.getByTestId('prep-steps').textContent).not.toContain('1a');
    expect(screen.getByTestId('prep-steps').textContent).not.toContain('1c');
    const locked = screen.getByTestId('steps-locked');
    expect(locked.textContent).toBe(t('prep.steps_locked'));
    expect(locked.getAttribute('data-copy-key')).toBe('prep.steps_locked');
    expect(locked.getAttribute('aria-disabled')).toBe('true');
    expect(locked.tagName).toBe('P');
    expect(screen.queryByTestId('step-2')).toBeNull();
    expect(screen.queryByTestId('step-3')).toBeNull();
    expect(document.querySelector('[data-copy-key="prep.progress_rule"]')?.textContent).toBe(
      t('prep.progress_rule'),
    );
    expect(document.body.textContent).not.toContain('清单都 ready');
    expect(screen.queryByTestId('quota-left')).toBeNull();
    expect(document.querySelector('[data-quota="jobprep_daily"]')).toBeTruthy();
    expect(screen.getByTestId('prep-app').className).toContain('w-full');
    expect(screen.getByTestId('prep-app').className).toContain('lg:flex-row');
    expect(screen.getByTestId('prep-stage').className).toContain('w-full');
    expect(screen.getByTestId('prep-stage').className).toContain('flex-1');
    expect(document.querySelector('aside')?.className).toContain('lg:w-80');
    expect(screen.queryByRole('link', { name: '面试押题' })).toBeNull();
    expect(screen.queryByTestId('step-plan')).toBeNull();

    first.unmount();
    renderApp(<PrepApp pollMs={60_000} />);
    expect((await screen.findByTestId('tab-analysis')).textContent).toBe('岗位拆解');
    expect(screen.getByTestId('tab-match').textContent).toBe('简历匹配度');
    expect(screen.getByTestId('steps-locked').textContent).toBe(t('prep.steps_locked'));
    expect(document.querySelector('[data-copy-key="prep.progress_rule"]')).toBeTruthy();
    expect(screen.queryByTestId('quota-left')).toBeNull();
    expect(screen.getByTestId('prep-stage').className).toContain('w-full');
    expect(screen.queryByTestId('step-2')).toBeNull();
  });

  it.each([
    ['skipped', { breakdown: 'ok', match: 'failed', plan: 'skipped' } as const],
    ['ok', { breakdown: 'ok', match: 'ok', plan: 'ok' } as const],
  ])('plan=%s 时只有岗位拆解和简历匹配度两个页签，刷新后还在', async (plan, stepStatus) => {
    const card = mockPrep.seed({
      title: `页签-${plan}`,
      phase: 'done',
      analyze_status: plan === 'ok' ? 'ready' : 'partial',
      step_status: stepStatus,
      progress: plan === 'ok' ? 100 : 0,
    });
    sessionStorage.setItem(CARD_KEY, card.id!);
    const first = renderApp(<PrepApp pollMs={60_000} />);
    const stage = await screen.findByTestId('card-stage');
    expect(tabLabels(stage)).toEqual(['岗位拆解', '简历匹配度']);
    expect(screen.getByTestId('tab-analysis').textContent).toBe('岗位拆解');
    expect(screen.getByTestId('tab-match').textContent).toBe('简历匹配度');
    expect(screen.queryByTestId('step-plan')).toBeNull();
    expect(screen.queryByRole('link', { name: '备战清单' })).toBeNull();
    expect(stage.textContent).not.toContain('备战清单');

    first.unmount();
    renderApp(<PrepApp pollMs={60_000} />);
    const again = await screen.findByTestId('card-stage');
    expect(tabLabels(again)).toEqual(['岗位拆解', '简历匹配度']);
    expect(again.textContent).not.toContain('备战清单');
    expect(screen.queryByTestId('step-plan')).toBeNull();
  });

  it('押题开关打开时第 2 步是链接，其余仍折成一行', async () => {
    mockPrep.setQuestionsEnabled(true);
    const card = mockPrep.seed({ title: '押题岗', phase: 'done', analyze_status: 'ready' });
    sessionStorage.setItem(CARD_KEY, card.id!);
    renderApp(<PrepApp pollMs={60_000} />);
    const step = await screen.findByTestId('step-2');
    expect(step.tagName).toBe('A');
    expect(step.getAttribute('href')).toBe('/prep/questions');
    expect(step.textContent).toBe('面试押题');
    expect(screen.getByTestId('steps-locked').textContent).toBe(t('prep.steps_locked'));
    expect(screen.queryByTestId('step-3')).toBeNull();
  });

  it('最后一张卡的菜单向上翻，不压新建岗位卡，也不进顶栏', async () => {
    const ids = mockPrep.seedCount(3);
    sessionStorage.setItem(CARD_KEY, ids[0]!);
    installMenuRects();
    renderApp(<PrepApp pollMs={60_000} />);
    const lastId = ids[ids.length - 1]!;
    fireEvent.click(await screen.findByTestId(`menu-${lastId}`));
    const menu = await screen.findByRole('menu');
    const idleDelete = within(menu).getByRole('button', { name: '删除' }) as HTMLButtonElement;
    expect(idleDelete.disabled).toBe(false);
    expect(idleDelete.getAttribute('aria-disabled')).toBeNull();
    expect(idleDelete.getAttribute('aria-describedby')).toBeNull();
    await waitFor(() => expect(menu.getAttribute('data-menu-placement')).toBe('above'));
    expect(menu.className).toContain('z-20');
    expect(menu.className).toContain('w-[120px]');
    expect(menu.style.top).toBe('340px');
    expect(menu.style.left).toBe('172px');
    expect(Number.parseFloat(menu.style.top)).toBeGreaterThanOrEqual(HEADER.bottom);
    expect(overlapsNewCard(menu)).toBe(false);
    const fresh = screen.getByTestId('new-card');
    expect(fresh.textContent).toContain('新建岗位卡');

    fireEvent.mouseDown(screen.getByText('岗位1'));
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());

    fireEvent.click(screen.getByTestId(`menu-${lastId}`));
    expect(await screen.findByRole('menu')).toBeTruthy();
    document.dispatchEvent(new Event('scroll'));
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());

    fireEvent.click(screen.getByTestId(`menu-${lastId}`));
    expect(await screen.findByRole('menu')).toBeTruthy();
    fireEvent.mouseDown(document.body);
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  });

  it('生成中只出现一处说明，骨架铺开，重新生成和删除置灰', async () => {
    const card = mockPrep.seed({
      title: '生成中的岗位',
      phase: 'running',
      analyze_status: 'generating',
      breakdown: null,
      progress: 0,
      step_status: { breakdown: 'pending', match: 'pending', plan: 'pending' },
    });
    sessionStorage.setItem(CARD_KEY, card.id!);
    renderApp(<PrepApp pollMs={60_000} />);
    expect(await screen.findByTestId('prep-running')).toBeTruthy();
    expect(document.querySelectorAll('[data-copy-key="prep.generating_update"]')).toHaveLength(1);
    expect(screen.getByText(t('prep.generating_update'))).toBeTruthy();
    expect(document.querySelector('[data-copy-key="prep.task_in_progress"]')).toBeNull();
    expect(document.querySelector('[data-copy-key="prep.generating"]')).toBeNull();
    expect(screen.queryByText(t('prep.task_in_progress'))).toBeNull();
    expect(screen.queryByTestId('quota-left')).toBeNull();
    // UX90-04：生成中只给「停止」，不再显示置灰的「重新生成」。
    expect(screen.queryByTestId('generate')).toBeNull();
    expect(screen.getByTestId('stop-generate').textContent).toBe(t('common.stop'));
    expect(screen.queryByTestId('retry-step')).toBeNull();
    expect(screen.getByTestId('step-generating').textContent).toBe('生成中');
    const skeleton = screen.getByTestId('analysis-skeleton');
    expect(skeleton.textContent).toContain('岗位要求');
    expect(skeleton.textContent).toContain('发展方向');
    const basis = screen.getByTestId('match-basis-skeleton');
    expect(basis.textContent).toContain('匹配依据');
    expect(basis.className).toContain('hidden');
    expect(basis.className).toContain('min-[1600px]:block');
    expect(screen.getByTestId('prep-stage').className).toContain('w-full');

    fireEvent.click(screen.getByTestId(`menu-${card.id}`));
    const menuDelete = within(screen.getByRole('menu')).getByRole('button', {
      name: '删除',
    }) as HTMLButtonElement;
    expect(menuDelete.disabled).toBe(true);
    expect(menuDelete.getAttribute('aria-disabled')).toBe('true');
    expect(menuDelete.parentElement?.getAttribute('title')).toBe(t('prep.task_in_progress'));
    const menuReason = document.getElementById(menuDelete.getAttribute('aria-describedby') ?? '');
    expect(menuReason?.textContent).toBe(t('prep.task_in_progress'));
    expect(menuReason?.getAttribute('data-copy-key')).toBe('prep.task_in_progress');
    fireEvent.click(within(screen.getByRole('menu')).getByRole('button', { name: '编辑' }));
    const formDelete = (await screen.findByRole('button', {
      name: '删除岗位卡',
    })) as HTMLButtonElement;
    expect(formDelete.disabled).toBe(true);
    expect(formDelete.getAttribute('aria-disabled')).toBe('true');
    expect(formDelete.parentElement?.getAttribute('title')).toBe(t('prep.task_in_progress'));
    const formReason = document.getElementById(formDelete.getAttribute('aria-describedby') ?? '');
    expect(formReason?.textContent).toBe(t('prep.task_in_progress'));
    expect(formReason?.getAttribute('data-copy-key')).toBe('prep.task_in_progress');
  });
});

function tabLabels(stage: HTMLElement) {
  const row = within(stage).getByTestId('tab-analysis').parentElement;
  if (!row) throw new Error('tab row missing');
  return [...row.children].map((node) => (node.textContent ?? '').trim());
}
