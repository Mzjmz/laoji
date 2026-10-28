// @vitest-environment jsdom
/**
 * AC-09-21 / AC-09-30 / AC-09-44（mock 页面）。
 * 不重复 prep-ui 的 AC-09-1（JD 字数与空态入口）、AC-09-24（写自述弹窗的小己）、
 * J26（关闭上传时的 403），也不重复 prep-contract-ui 的 409 reason=redacting。
 * 和 PRD v2.7 不一致时用 it.fails 锁住，不改产品代码。
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useEffect, type ReactElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrepApp } from '@/components/prep/PrepApp';
import { ToastProvider, useToast } from '@/components/ui/Toast';
import { request } from '@/lib/api/client';
import { makeQueryClient } from '@/lib/api/hooks';
import { registerErrorSink } from '@/lib/errors';
import { t } from '@/lib/i18n';
import type { PrepCard } from '@/lib/prep/types';
import { mockPrep } from '@/mocks/fe-a-prep';
import { server } from '@/mocks/node';
import { cards } from '@/mocks/prep/state';

vi.mock('next/navigation', () => ({
  usePathname: () => '/prep',
  useRouter: () => ({ replace: () => {}, push: () => {}, refresh: () => {} }),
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
  }: {
    href: string;
    children?: ReactNode;
  } & React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

const generateCalls: string[] = [];
let publicConfigGets = 0;
const GENERATE = /\/job-cards\/[^/?]+\/(breakdown|match|questions)(?:\?|$)/;

function watchRequest({ request }: { request: Request }) {
  const url = request.url;
  if (request.method === 'GET' && url.includes('/config/public')) publicConfigGets += 1;
  if (request.method === 'POST' && GENERATE.test(url)) {
    generateCalls.push(`${request.method} ${url}`);
  }
}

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

function select(id: string) {
  sessionStorage.setItem('laoji.prep.card', id);
}

function crossBorderText() {
  return t('prep.cross_border').replace('[了解更多]', '了解更多');
}

function expectCrossBorder(dialog: HTMLElement) {
  const node = dialog.querySelector('[data-copy-key="prep.cross_border"]');
  expect(node).toBeTruthy();
  expect(node?.textContent).toBe(crossBorderText());
  expect(node?.querySelector('a')?.getAttribute('href')).toBe('/help');
}

function expectNoConsent() {
  expect(screen.getAllByRole('dialog')).toHaveLength(1);
  expect(screen.queryByRole('checkbox')).toBeNull();
  const text = screen.getByRole('dialog').textContent ?? '';
  expect(text).not.toContain('勾选');
  expect(text).not.toContain('单独同意');
  expect(text).not.toContain('跨境告知');
}

async function openNew() {
  fireEvent.click(await screen.findByTestId('new-card'));
  const dialog = await screen.findByTestId('card-dialog');
  expect(screen.getByRole('heading', { name: '新建岗位卡' })).toBeTruthy();
  await waitFor(() => expect(publicConfigGets).toBeGreaterThan(0));
  return dialog;
}

async function openEdit(id: string) {
  fireEvent.click(await screen.findByTestId(`menu-${id}`));
  fireEvent.click(screen.getByRole('button', { name: '编辑' }));
  const dialog = await screen.findByTestId('card-dialog');
  expect(screen.getByRole('heading', { name: '编辑岗位卡' })).toBeTruthy();
  await waitFor(() => expect(publicConfigGets).toBeGreaterThan(0));
  return dialog;
}

function expectResumeShown() {
  const field = screen.getByTestId('resume-field');
  expect(field.querySelector('input[type="file"]')).toBeTruthy();
  expect(field.querySelector('select[aria-label="已有简历"]')).toBeTruthy();
  expect(field.textContent).not.toContain(t('prep.resume_upload_disabled'));
}

function expectResumeHidden() {
  const field = screen.getByTestId('resume-field');
  expect(field.querySelector('input[type="file"]')).toBeNull();
  expect(field.querySelector('select')).toBeNull();
  expect(field.textContent).toContain(t('prep.resume_upload_disabled'));
}

/** PRD：pending 文案在简历字段下一行，带加载指示，这一格不放小己。 */
function pendingView() {
  const line = document.querySelector('[data-copy-key="prep.resume_pending"]');
  const field = document.querySelector('[data-testid="resume-field"]');
  const next = field?.nextElementSibling ?? null;
  const underResume =
    !!line && !!field && (field.contains(line) || next === line || !!next?.contains(line));
  const host = line?.closest('[data-cell="J17"]') ?? line?.parentElement ?? null;
  return {
    text: line?.textContent?.replace(/\s+/g, '') ?? null,
    underResume,
    loading: !!host?.querySelector('.animate-pulse'),
    xiaoji: !!host?.querySelector('img'),
  };
}

async function expectPendingBlocksGenerate() {
  const before = generateCalls.length;
  const button = await screen.findByTestId('generate');
  expect(button.textContent).toContain('生成');
  expect((button as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(button);
  await waitFor(() => {
    expect({
      calls: generateCalls.slice(before),
      used: mockPrep.quota().used,
      reserved: mockPrep.quota().reserved,
      ...pendingView(),
    }).toEqual({
      calls: [],
      used: 0,
      reserved: 0,
      text: t('prep.resume_pending'),
      underResume: true,
      loading: true,
      xiaoji: false,
    });
  });
}

async function expectGenerateEnabledWhenOk(id: string) {
  const rec = cards.get(id);
  if (!rec) throw new Error('missing card');
  rec.card.redact_status = 'ok';
  await waitFor(() => {
    expect((screen.getByTestId('generate') as HTMLButtonElement).disabled).toBe(false);
  });
  expect(document.querySelector('[data-copy-key="prep.resume_pending"]')).toBeNull();
  expect(generateCalls).toEqual([]);
  expect(mockPrep.quota()).toMatchObject({ used: 0, reserved: 0 });
}

beforeEach(() => {
  sessionStorage.clear();
  generateCalls.length = 0;
  publicConfigGets = 0;
  server.events.on('request:start', watchRequest);
});

afterEach(() => {
  server.events.removeListener('request:start', watchRequest);
  cleanup();
  registerErrorSink({ toast: () => {}, toLogin: () => {} });
});

describe('AC-09-21 岗位卡弹窗的跨境说明和简历字段', () => {
  it('AC-09-21 新建岗位卡显示 prep.cross_border，默认显示简历字段，上传不弹同意框', async () => {
    renderApp(<PrepApp pollMs={20} />);
    const dialog = await openNew();
    expectCrossBorder(dialog);
    expectResumeShown();
    expectNoConsent();
    const input = screen.getByTestId('resume-field').querySelector('input[type="file"]');
    expect(input).toBeTruthy();
    fireEvent.change(input!, {
      target: { files: [new File(['熟悉 Hive SQL'], 'cv.txt', { type: 'text/plain' })] },
    });
    // 选文件就会发出上传。同意框若存在，会挡在这次请求之前。
    await waitFor(() => {
      const text = screen.getByTestId('card-dialog').textContent ?? '';
      expect(text.includes('cv.txt') || text.includes(t('common.error'))).toBe(true);
    });
    expectNoConsent();
    expectCrossBorder(screen.getByTestId('card-dialog'));
    expectResumeShown();
  });

  it('AC-09-21 编辑岗位卡显示 prep.cross_border，resume_upload_enabled=true 时显示简历字段', async () => {
    const card = mockPrep.seed({ title: '编辑卡' });
    select(card.id!);
    renderApp(<PrepApp pollMs={20} />);
    const dialog = await openEdit(card.id!);
    expect(dialog.getAttribute('data-cell')).toBe('J13');
    expectCrossBorder(dialog);
    expectResumeShown();
    expectNoConsent();
  });

  it('AC-09-21 resume_upload_enabled=false 时新建和编辑都隐藏简历字段，仍显示 prep.cross_border', async () => {
    mockPrep.setUploadEnabled(false);
    const card = mockPrep.seed({ title: '关闭上传' });
    select(card.id!);
    renderApp(<PrepApp pollMs={20} />);
    const created = await openNew();
    await waitFor(() => expectResumeHidden());
    expectCrossBorder(created);
    expectNoConsent();
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByTestId('card-dialog')).toBeNull());
    const edited = await openEdit(card.id!);
    await waitFor(() => expectResumeHidden());
    expectCrossBorder(edited);
    expectNoConsent();
  });
});

describe('AC-09-30 简历脱敏未完成时不能生成', () => {
  function seedPending(title: string) {
    const card = mockPrep.seed({
      title,
      redact_status: 'pending',
      has_resume: true,
    });
    select(card.id!);
    return card;
  }

  it('AC-09-30 岗位解析页 redact_status=pending 时点生成不调模型、不扣次，显示 prep.resume_pending', async () => {
    const card = seedPending('解析待脱敏');
    renderApp(<PrepApp pollMs={20} />);
    await screen.findByRole('heading', { name: '岗位解析' });
    await expectPendingBlocksGenerate();
    await expectGenerateEnabledWhenOk(card.id!);
  });

  it('AC-09-30 匹配页 redact_status=pending 时点生成不调模型、不扣次，显示 prep.resume_pending', async () => {
    const card = seedPending('匹配待脱敏');
    renderApp(<PrepApp view="match" pollMs={20} />);
    await screen.findByTestId('match-panel');
    await expectPendingBlocksGenerate();
    await expectGenerateEnabledWhenOk(card.id!);
  });
});

describe('AC-09-44 押题开关关闭', () => {
  it('AC-09-44 feature_questions_enabled=false 时押题入口灰态，点击不调用押题', async () => {
    mockPrep.setQuestionsEnabled(false);
    const card = mockPrep.seed({ title: '押题关' });
    select(card.id!);
    renderApp(<PrepApp pollMs={20} />);
    const step = await screen.findByTestId('step-2');
    await waitFor(() => expect(publicConfigGets).toBeGreaterThan(0));
    expect(step.tagName).toBe('SPAN');
    expect(step.getAttribute('aria-disabled')).toBe('true');
    expect(step.getAttribute('data-coming-soon')).toBe('true');
    expect(step.textContent).toContain('面试押题');
    expect(step.textContent).toContain(t('prep.coming_soon'));
    expect(step.querySelector('a,button')).toBeNull();
    const before = generateCalls.length;
    fireEvent.click(step);
    await waitFor(() => expect(generateCalls.slice(before)).toEqual([]));
    expect(generateCalls.some((url) => url.includes('/questions'))).toBe(false);
  });

  it('AC-09-44 完成岗位解析不调用押题、不生成 questions_json', async () => {
    mockPrep.setQuestionsEnabled(false);
    const card = mockPrep.seed({ title: '解析不押题' });
    select(card.id!);
    renderApp(<PrepApp pollMs={20} />);
    fireEvent.click(await screen.findByTestId('generate'));
    await waitFor(
      () => expect(screen.getByTestId('progress').getAttribute('data-progress')).toBe('100'),
      { timeout: 8000 },
    );
    expect(generateCalls.filter((url) => url.includes('/questions'))).toEqual([]);
    expect(generateCalls.some((url) => url.includes('/breakdown'))).toBe(true);
    const detail = await request<PrepCard>('get', '/job-cards/{jobCardId}', {
      params: { jobCardId: card.id! },
    });
    expect(detail.questions ?? null).toBeNull();
    expect(detail.questions_status ?? 'none').toBe('none');
    expect(detail.generic_questions ?? false).toBe(false);
    expect(mockPrep.events().some((event) => event.name === 'questions_generate')).toBe(false);
    expect(screen.getByTestId('step-2').getAttribute('aria-disabled')).toBe('true');
    expect(mockPrep.quota().used).toBe(1);
  });
});
