// @vitest-environment jsdom
/**
 * Q11-21：PrepApp 的 normal / partial / failed / full / no card / conflict。
 * 收集 data-copy-key，每一条都要在 error-map，并且在 PRD v2.7 附录 F 的 prep.* 里。
 * 报告上的 ai.disclaimer 也是附录 F（§4 规则 7），允许这一条非 prep.* key。
 * category.name_exists 与 entry.limit 不得出现。
 * 附录 F 名单按 PRD 表写死，不从 error-map 反推（表外的 prep.* 不能混进来）。
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { useEffect, type ReactElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CARD_KEY } from '@/components/prep/model';
import { PrepApp } from '@/components/prep/PrepApp';
import { ToastProvider, useToast } from '@/components/ui/Toast';
import { makeQueryClient } from '@/lib/api/hooks';
import { COPY, type CopyKey } from '@/lib/generated/error-map';
import { registerErrorSink } from '@/lib/errors';
import { t } from '@/lib/i18n';
import { mockPrep } from '@/mocks/fe-a-prep';

/** PRD v2.7 附录 F 里以 prep. 开头的 key，按表中顺序。 */
const APPENDIX_F_PREP = [
  'prep.no_card',
  'prep.jd_too_short',
  'prep.generating',
  'prep.steps_locked',
  'prep.progress_rule',
  'prep.generating_update',
  'prep.failed',
  'prep.circuit_open',
  'prep.too_fast',
  'prep.self_intro_limit',
  'prep.match_high',
  'prep.coming_soon',
  'prep.retry_limit_card',
  'prep.retry_limit_user',
  'prep.resume_pending',
  'prep.job_cards_full',
  'prep.upload_hint',
  'prep.step_failed',
  'prep.match_low_conf',
  'prep.cross_border',
  'prep.resume_redact_failed',
  'prep.delete_card_confirm',
  'prep.card_deleted',
  'prep.resume_parse_failed',
  'prep.resume_delete_confirm',
  'prep.evidence_jd',
  'prep.match_no_resume',
  'prep.upload_resume_cta',
  'prep.match_guide',
  'prep.q_generic',
  'prep.no_evidence',
  'prep.resume_updated',
  'prep.resume_updated_free',
  'prep.retry_expired',
  'prep.regenerate_confirm',
  'prep.task_in_progress',
] as const;

const APPENDIX_F_PREP_SET = new Set<string>(APPENDIX_F_PREP);
/** 附录 F 里不是 prep.* 的 key：报告页的 ai.disclaimer，生成中的 common.elapsed / common.stop。 */
const APPENDIX_F_ALSO = new Set(['ai.disclaimer', 'common.elapsed', 'common.stop']);
const BANNED = new Set(['category.name_exists', 'entry.limit']);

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

function renderedKeys(): string[] {
  return [...document.querySelectorAll('[data-copy-key]')].map(
    (el) => el.getAttribute('data-copy-key') ?? '',
  );
}

function report(state: string, keys: string[]): string {
  return keys.map((key) => `${state} + ${key}`).join(', ');
}

/** 缺失时失败信息带「状态 + key」。 */
function assertPrepKeys(state: string, keys: string[]) {
  const unique = [...new Set(keys)];
  const missing = unique.filter((key) => !(key in COPY));
  const outside = unique.filter(
    (key) => !APPENDIX_F_PREP_SET.has(key) && !APPENDIX_F_ALSO.has(key),
  );
  const banned = unique.filter((key) => BANNED.has(key));
  expect(missing, report(state, missing)).toEqual([]);
  expect(outside, report(state, outside)).toEqual([]);
  expect(banned, report(state, banned)).toEqual([]);
  expect(unique.length, state).toBeGreaterThan(0);
  for (const key of unique) {
    const nodes = document.querySelectorAll(`[data-copy-key="${key}"]`);
    expect(nodes.length, `${state} + ${key}`).toBeGreaterThan(0);
    for (const node of nodes) expectCopyText(key, node.textContent);
  }
}

/** 无插值的 key 必须逐字相等。common.elapsed 这类带 {m}{s} 的，对上填好的句子。 */
function expectCopyText(key: string, text: string | null) {
  const template = t(key as CopyKey);
  if (!template.includes('{')) {
    expect(text).toBe(template);
    return;
  }
  const pattern = template.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\{[^}]+\\\}/g, '.+');
  expect(text ?? '').toMatch(new RegExp(`^${pattern}$`));
}

function pin(id: string | undefined) {
  if (!id) throw new Error('missing card id');
  sessionStorage.setItem(CARD_KEY, id);
}

function absent(keys: string[]) {
  for (const key of keys) {
    expect(document.querySelector(`[data-copy-key="${key}"]`), key).toBeNull();
  }
}

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  registerErrorSink({ toast: () => {}, toLogin: () => {} });
});

describe('附录 F prep.*：PrepApp 六态的 data-copy-key', () => {
  it('AC-09-12 附录 F normal：data-copy-key 属于 error-map 与附录 F prep.*，且没有 category.name_exists 或 entry.limit', async () => {
    const card = mockPrep.seed({
      title: '正常岗位',
      analyze_status: 'ready',
      phase: 'done',
      step_status: { breakdown: 'ok', match: 'ok', plan: 'ok' },
      progress: 100,
      breakdown: {
        summary: '这个岗位要做离线数仓、任务开发和指标口径。',
        skills: [{ name: 'Hive', kind: 'hard', weight: 100 }],
        career_paths: [{ track: 'tech_expert', desc: '深耕数仓模型' }],
      },
    });
    pin(card.id);
    renderApp(<PrepApp pollMs={60_000} />);
    expect(await screen.findByTestId('breakdown')).toBeTruthy();
    await waitFor(() =>
      expect(document.querySelector('[data-copy-key="prep.steps_locked"]')).toBeTruthy(),
    );
    expect(document.querySelector('[data-copy-key="prep.progress_rule"]')?.textContent).toBe(
      t('prep.progress_rule'),
    );
    absent([
      'prep.failed',
      'prep.step_failed',
      'prep.job_cards_full',
      'prep.no_card',
      'prep.task_in_progress',
      'prep.generating',
    ]);
    assertPrepKeys('normal', renderedKeys());
    expect(document.querySelectorAll('[data-copy-key="ai.disclaimer"]')).toHaveLength(1);
    expect(document.querySelector('[data-copy-key="ai.disclaimer"]')?.textContent).toBe(
      t('ai.disclaimer'),
    );
  });

  it('AC-09-17a 附录 F partial：data-copy-key 属于 error-map 与附录 F prep.*，且没有 category.name_exists 或 entry.limit', async () => {
    const card = mockPrep.seed({
      title: '部分失败',
      analyze_status: 'partial',
      phase: 'awaiting_retry',
      step_status: { breakdown: 'ok', match: 'failed', plan: 'skipped' },
      progress: 0,
      breakdown: { summary: '已成功的拆解还在。', skills: [], career_paths: [] },
    });
    pin(card.id);
    renderApp(<PrepApp pollMs={60_000} />);
    await waitFor(() =>
      expect(document.querySelector('[data-copy-key="prep.step_failed"]')).toBeTruthy(),
    );
    absent(['prep.failed', 'prep.no_card', 'prep.job_cards_full', 'prep.task_in_progress']);
    assertPrepKeys('partial', renderedKeys());
    expect(document.querySelectorAll('[data-copy-key="ai.disclaimer"]')).toHaveLength(1);
    expect(document.querySelector('[data-copy-key="ai.disclaimer"]')?.textContent).toBe(
      t('ai.disclaimer'),
    );
  });

  it('AC-09-9 附录 F failed：data-copy-key 属于 error-map 与附录 F prep.*，且没有 category.name_exists 或 entry.limit', async () => {
    const card = mockPrep.seed({
      title: '生成失败',
      analyze_status: 'failed',
      phase: 'failed',
      step_status: { breakdown: 'failed', match: 'skipped', plan: 'skipped' },
      progress: 0,
    });
    pin(card.id);
    renderApp(<PrepApp pollMs={60_000} />);
    await waitFor(() =>
      expect(document.querySelector('[data-copy-key="prep.failed"]')).toBeTruthy(),
    );
    expect(document.querySelector('[data-copy-key="prep.failed"]')?.getAttribute('data-cell')).toBe(
      'J5',
    );
    absent([
      'prep.step_failed',
      'prep.no_card',
      'prep.job_cards_full',
      'prep.task_in_progress',
      'ai.disclaimer',
    ]);
    assertPrepKeys('failed', renderedKeys());
  });

  it('AC-09-36 附录 F full：data-copy-key 属于 error-map 与附录 F prep.*，且没有 category.name_exists 或 entry.limit', async () => {
    const ids = mockPrep.seedCount(50);
    pin(ids[0]);
    renderApp(<PrepApp pollMs={60_000} />);
    await waitFor(() =>
      expect(document.querySelector('[data-copy-key="prep.job_cards_full"]')).toBeTruthy(),
    );
    expect(
      document.querySelector('[data-copy-key="prep.job_cards_full"]')?.getAttribute('data-cell'),
    ).toBe('J15');
    expect((screen.getByTestId('new-card') as HTMLButtonElement).disabled).toBe(true);
    await screen.findByTestId('card-stage');
    await waitFor(() =>
      expect(document.querySelector('[data-copy-key="common.loading"]')).toBeNull(),
    );
    absent([
      'prep.no_card',
      'prep.failed',
      'prep.step_failed',
      'prep.task_in_progress',
      'ai.disclaimer',
    ]);
    assertPrepKeys('full', renderedKeys());
  });

  it('AC-09-39 附录 F no card：data-copy-key 属于 error-map 与附录 F prep.*，且没有 category.name_exists 或 entry.limit', async () => {
    renderApp(<PrepApp pollMs={60_000} />);
    expect(await screen.findByTestId('empty-cards')).toBeTruthy();
    await waitFor(() =>
      expect(document.querySelector('[data-copy-key="prep.no_card"]')).toBeTruthy(),
    );
    absent([
      'prep.failed',
      'prep.step_failed',
      'prep.job_cards_full',
      'prep.task_in_progress',
      'ai.disclaimer',
    ]);
    assertPrepKeys('no card', renderedKeys());
  });

  it('AC-09-51 附录 F conflict：data-copy-key 属于 error-map 与附录 F prep.*，且没有 category.name_exists 或 entry.limit', async () => {
    // GET 会推进 generating。三步都已 ok 时 advance 直接返回，J24 不会被下一拍冲掉。
    const card = mockPrep.seed({
      title: '同卡冲突',
      analyze_status: 'generating',
      phase: 'running',
      step_status: { breakdown: 'ok', match: 'ok', plan: 'ok' },
      progress: 0,
    });
    pin(card.id);
    renderApp(<PrepApp pollMs={60_000} />);
    await waitFor(() =>
      expect(document.querySelector('[data-copy-key="common.elapsed"]')).toBeTruthy(),
    );
    expect(document.querySelectorAll('[data-copy-key="prep.generating_update"]')).toHaveLength(1);
    expect(document.querySelector('[data-copy-key="common.stop"]')).toBeTruthy();
    expect(document.body.textContent).not.toContain('大约需要 1 分钟');
    absent([
      'prep.generating',
      'prep.task_in_progress',
      'prep.failed',
      'prep.step_failed',
      'prep.no_card',
      'prep.job_cards_full',
      'ai.disclaimer',
    ]);
    assertPrepKeys('conflict', renderedKeys());
  });
});
