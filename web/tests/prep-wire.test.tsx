// @vitest-environment jsdom
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { AnchorHTMLAttributes, ReactNode } from 'react';
import { cleanup, screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PrepApp } from '@/components/prep/PrepApp';
import { isJobCardInFlight } from '@/lib/api/hooks';
import * as prep from '@/lib/api/prep';
import { ApiError } from '@/lib/errors';
import { mockPrep } from '@/mocks/fe-a-prep';
import { handlers, resetMockState } from '@/mocks/handlers';
import { server } from '@/mocks/node';
import { renderWithProviders } from './components/render-with-providers';

const JD = '岗'.repeat(50);
const ROOT = process.cwd();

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
  } & AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

async function fail(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    return e as ApiError;
  }
  throw new Error('expected failure');
}

async function untilSettled(id: string) {
  let card = await prep.getJobCard(id);
  for (let i = 0; i < 12 && isJobCardInFlight(card); i++) card = await prep.getJobCard(id);
  if (isJobCardInFlight(card))
    throw new Error(`still in flight: ${JSON.stringify(card.step_status)}`);
  return card;
}

function pinClock() {
  let now = Date.parse('2026-10-23T01:00:00Z');
  mockPrep.setClock(() => now);
  return (ms: number) => {
    now += ms;
  };
}

afterEach(() => cleanup());

describe('prep 调用层', () => {
  it('AC-09-1 49 个码点 POST /job-cards 为 prep.jd_too_short，50 个码点可建卡', async () => {
    const bad = await fail(prep.createJobCard({ title: '码点', jd_text: '😀'.repeat(49) }));
    expect(bad).toMatchObject({
      status: 400,
      code: 'VALIDATION_ERROR',
      details: { field: 'jd_text' },
    });
    expect(prep.prepError(bad).key).toBe('prep.jd_too_short');
    expect(mockPrep.cardIds()).toHaveLength(0);
    const card = await prep.createJobCard({ title: '码点', jd_text: '😀'.repeat(50) });
    expect([...(card.jd_text ?? '')].length).toBe(50);
    expect((await prep.listJobCards()).items?.some((row) => row.id === card.id)).toBe(true);
  });

  it('AC-09-1 PrepApp 只从 GET /api/v1/job-cards 取列表', async () => {
    const id = '00000000-0000-4000-8000-0000000000c1';
    const card = {
      id,
      phase: 'done' as const,
      title: '数仓开发',
      company: null,
      has_resume: false,
      analyze_status: 'none' as const,
      progress: 0 as const,
      step_status: {
        breakdown: 'pending' as const,
        match: 'pending' as const,
        plan: 'pending' as const,
      },
      questions_status: 'none' as const,
      match_score: null,
      match_basis: null,
      confidence: null,
      updated_at: '2026-10-23T09:00:00Z',
    };
    server.use(
      http.get('*/api/v1/job-cards', () => HttpResponse.json({ items: [card], next_cursor: null })),
      http.get('*/api/v1/job-cards/:jobCardId', () => HttpResponse.json(card)),
    );
    renderWithProviders(<PrepApp />);
    expect(await screen.findByText('数仓开发')).toBeTruthy();
    expect(mockPrep.cardIds()).toHaveLength(0);
    const app = readFileSync(join(ROOT, 'src/components/prep/PrepApp.tsx'), 'utf8');
    const client = readFileSync(join(ROOT, 'src/lib/api/prep.ts'), 'utf8');
    expect(app).toContain('listJobCards');
    expect(app).not.toMatch(/@\/mocks|mockPrep/);
    expect(client).not.toMatch(/@\/mocks|mockPrep/);
    for (const file of ['PrepApp.tsx', 'CardColumn.tsx', 'CardStage.tsx', 'JobCardForm.tsx']) {
      const src = readFileSync(join(ROOT, 'src/components/prep', file), 'utf8');
      expect(src).not.toMatch(/['"]\/job-cards/);
    }
  });

  it('AC-09-2 POST breakdown 后轮询 GET 至进度 100，含硬软技能和三条发展线', async () => {
    const card = await prep.createJobCard({ title: '数据开发', jd_text: JD });
    const accepted = await prep.generateAnalysis(card.id!);
    expect(accepted).toMatchObject({ analyze_status: 'generating', phase: 'running' });
    const done = await untilSettled(card.id!);
    expect(done.progress).toBe(100);
    expect(done.analyze_status).toBe('ready');
    expect(done.breakdown?.skills?.some((s) => s.kind === 'hard')).toBe(true);
    expect(done.breakdown?.skills?.some((s) => s.kind === 'soft')).toBe(true);
    expect(done.breakdown?.career_paths).toHaveLength(3);
    expect(mockPrep.quota()).toMatchObject({ used: 1, reserved: 0 });
  });

  it('AC-09-9 步骤 1 失败不扣次，重新生成成功只结算 1 次', async () => {
    const card = await prep.createJobCard({ title: '数据开发', jd_text: JD });
    await prep.generateAnalysis(card.id!, { headers: { 'x-mock-scenario': 'step1_fail' } });
    const failed = await untilSettled(card.id!);
    expect(failed.analyze_status).toBe('failed');
    expect(failed.step_status).toEqual({ breakdown: 'failed', match: 'skipped', plan: 'skipped' });
    expect(mockPrep.quota()).toMatchObject({ used: 0, reserved: 0 });
    await prep.generateAnalysis(card.id!);
    const done = await untilSettled(card.id!);
    expect(done.analyze_status).toBe('ready');
    expect(mockPrep.quota().used).toBe(1);
  });

  it('AC-09-17a 步骤 2 失败保留预留，重试成功只结算 1 次', async () => {
    const card = await prep.createJobCard({ title: '数据开发', jd_text: JD });
    await prep.generateAnalysis(card.id!, { headers: { 'x-mock-scenario': 'step2_fail' } });
    const partial = await untilSettled(card.id!);
    expect(partial.phase).toBe('awaiting_retry');
    expect(partial.step_status).toEqual({ breakdown: 'ok', match: 'failed', plan: 'skipped' });
    expect(mockPrep.quota()).toMatchObject({ used: 0, reserved: 1 });
    const retried = await prep.retryStep(card.id!);
    expect(retried).toMatchObject({ analyze_status: 'generating', phase: 'running' });
    const done = await untilSettled(card.id!);
    expect(done.step_status).toEqual({ breakdown: 'ok', match: 'ok', plan: 'ok' });
    expect(mockPrep.quota()).toMatchObject({ used: 1, reserved: 0 });
  });

  it('AC-09-40 步骤 2 保留拆解且步骤 3 skipped；步骤 3 失败已结算，重试不加次', async () => {
    const advance = pinClock();
    const step2 = await prep.createJobCard({ title: '甲', jd_text: JD });
    await prep.generateAnalysis(step2.id!, { headers: { 'x-mock-scenario': 'step2_fail' } });
    const partial = await untilSettled(step2.id!);
    expect(partial.breakdown?.career_paths).toHaveLength(3);
    expect(partial.step_status?.plan).toBe('skipped');
    expect(mockPrep.quota().used).toBe(0);
    advance(61_000);
    const step3 = await prep.createJobCard({ title: '乙', jd_text: JD });
    await prep.generateAnalysis(step3.id!, { headers: { 'x-mock-scenario': 'step3_fail' } });
    const planFailed = await untilSettled(step3.id!);
    expect(planFailed.analyze_status).toBe('partial');
    expect(planFailed.step_status).toEqual({ breakdown: 'ok', match: 'ok', plan: 'failed' });
    expect(mockPrep.quota().used).toBe(1);
    advance(61_000);
    await prep.retryStep(step3.id!);
    const done = await untilSettled(step3.id!);
    expect(done.step_status?.plan).toBe('ok');
    expect(mockPrep.quota().used).toBe(1);
  });

  it('AC-09-40 handlers.ts 测试桩按 openapi 路径列出、修改、勾选和删除', async () => {
    resetMockState();
    server.use(...handlers);
    const created = await prep.createJobCard({ title: '桩', jd_text: 'x' });
    expect(created.title).toBe('大数据开发工程师');
    expect((await prep.listJobCards()).items?.map((row) => row.id)).toEqual([created.id]);
    const patched = await prep.updateJobCard(created.id!, { title: '改名' });
    expect(patched.title).toBe('改名');
    const checked = await prep.patchChecklist(created.id!, [
      { id: 'c1', text: '补笔记', done: true },
    ]);
    expect(checked.plan?.checklist?.[0]).toMatchObject({ id: 'c1', done: true });
    await prep.deleteJobCard(created.id!);
    expect((await prep.listJobCards()).items ?? []).toHaveLength(0);
  });

  it('AC-09-1 卡片列显示标题、公司和简历标记，列表响应没有 jd_text', async () => {
    const src = readFileSync(join(ROOT, 'src/components/prep/CardColumn.tsx'), 'utf8');
    expect(src).not.toMatch(/jd_text/);
    const card = await prep.createJobCard({
      title: '数仓开发',
      company: '示例云',
      jd_text: JD,
    });
    const items = (await prep.listJobCards()).items ?? [];
    const row = items.find((item) => item.id === card.id);
    expect(row).toMatchObject({ title: '数仓开发', company: '示例云', has_resume: false });
    for (const item of items) expect(item).not.toHaveProperty('jd_text');
    expect((await prep.getJobCard(card.id!)).jd_text).toBe(JD);
    renderWithProviders(<PrepApp />);
    expect(await screen.findByText('数仓开发')).toBeTruthy();
    expect(screen.getByText('示例云 · 无简历')).toBeTruthy();
    expect(screen.queryByText(/JD：/)).toBeNull();
  });

  it.fails('AC-09-17a DEFECT: 生产没有 POST /job-cards/{id}/retry', () => {
    // DEFECT: openapi retryJobCardStep。重试此步已走调用层，当前 app 路由只有 breakdown。
    expect(existsSync(join(ROOT, 'src/app/api/v1/job-cards/[jobCardId]/retry/route.ts'))).toBe(
      true,
    );
  });

  it('AC-09-40 DEFECT: 生产没有 DELETE /job-cards/{id}', () => {
    // DEFECT: openapi deleteJobCard。删卡已走调用层，route.ts 尚未导出 DELETE。
    const src = readFileSync(join(ROOT, 'src/app/api/v1/job-cards/[jobCardId]/route.ts'), 'utf8');
    expect(src).toMatch(/export const DELETE/);
  });
});
