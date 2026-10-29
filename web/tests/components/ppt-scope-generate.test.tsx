// @vitest-environment jsdom
/**
 * AC-12-1 范围确认卡片，右侧面板停在第 1 步。
 * AC-12-6 失败提示 ppt.failed（不扣次）。生成中有进度，连点只提交一次。
 * AC-12-7 剩余 0 次时生成按钮置灰，提示 quota.exhausted。
 * 不渲染下载按钮（Q12-18）。
 */
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { GenerateStep } from '@/components/ppt/GenerateStep';
import { ScopeStep, type PptScope } from '@/components/ppt/ScopeStep';
import { QUOTA_LABEL } from '@/lib/api/hooks';
import { t } from '@/lib/i18n';

const base: PptScope = {
  book_title: '活着',
  audience: '团队分享',
  pages: 12,
  focus_chapters: ['第5章', '第6章'],
};

function ScopeHarness({
  initial = base,
  onNext = () => {},
}: {
  initial?: PptScope;
  onNext?: () => void;
}) {
  const [scope, setScope] = useState(initial);
  const [confirmed, setConfirmed] = useState(false);
  return (
    <ScopeStep
      scope={scope}
      confirmed={confirmed}
      onChange={setScope}
      onConfirm={() => setConfirmed(true)}
      onEdit={() => setConfirmed(false)}
      onNext={onNext}
    />
  );
}

function currentStep(): HTMLElement {
  const items = screen.getAllByRole('listitem');
  const hit = items.filter((el) => el.getAttribute('aria-current') === 'step');
  expect(hit).toHaveLength(1);
  return hit[0]!;
}

function disabled(name: string): HTMLButtonElement {
  const btn = screen.getByRole('button', { name }) as HTMLButtonElement;
  expect(btn.disabled).toBe(true);
  return btn;
}

afterEach(cleanup);

describe('PPT 范围与生成', () => {
  it('AC-12-1 出现范围确认卡片，右侧面板停在第 1 步', () => {
    render(<ScopeHarness />);
    expect(screen.getByRole('region', { name: '范围确认卡片' }).textContent).toContain(
      '第5章 · 第6章 · 12 页 · 团队分享',
    );
    expect(screen.getByTestId('ppt-scope-panel').getAttribute('data-step')).toBe('1');
    expect(currentStep().textContent).toContain('1 范围');
    disabled('下一步：生成大纲');
  });

  it('AC-12-1 确认范围并进入下一步后，面板仍停在第 1 步', () => {
    const onNext = vi.fn();
    render(<ScopeHarness onNext={onNext} />);
    fireEvent.click(screen.getByRole('button', { name: '确认范围' }));
    expect(screen.getByText('已确认')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '下一步：生成大纲' }));
    expect(onNext).toHaveBeenCalledTimes(1);
    expect(currentStep().textContent).toContain('1 范围');
    expect(screen.getByTestId('ppt-scope-panel').getAttribute('data-step')).toBe('1');
    fireEvent.click(screen.getByRole('button', { name: '修改' }));
    expect(screen.getByRole('button', { name: '确认范围' })).toBeTruthy();
    expect(currentStep().textContent).toContain('1 范围');
  });

  it('AC-12-1 修改章节和用途会写进确认卡片，步骤不变', () => {
    render(<ScopeHarness />);
    fireEvent.click(screen.getByRole('button', { name: '第1章' }));
    fireEvent.click(screen.getByRole('radio', { name: '读书笔记' }));
    const card = screen.getByTestId('scope-card').textContent ?? '';
    expect(card).toContain('第1章');
    expect(card).toContain('读书笔记');
    expect(card).not.toContain('团队分享');
    expect(currentStep().textContent).toContain('1 范围');
  });

  it.each([2, 31])('AC-12-1 页数 %s 停在第 1 步并提示 ppt.pages_range', (pages) => {
    render(<ScopeHarness initial={{ ...base, pages }} />);
    const alert = screen.getByRole('alert');
    expect(alert.getAttribute('data-copy-key')).toBe('ppt.pages_range');
    expect(alert.textContent).toBe(t('ppt.pages_range'));
    disabled('确认范围');
    disabled('下一步：生成大纲');
    expect(currentStep().textContent).toContain('1 范围');
  });

  it('AC-12-7 剩余 0 次时生成按钮置灰并提示 quota.exhausted', () => {
    const onGenerate = vi.fn();
    render(<GenerateStep status="draft" remaining={0} onGenerate={onGenerate} />);
    const btn = disabled('生成');
    const alert = screen.getByRole('alert');
    expect(alert.getAttribute('data-copy-key')).toBe('quota.exhausted');
    expect(alert.textContent).toBe(t('quota.exhausted', { 功能: QUOTA_LABEL.ppt_daily }));
    fireEvent.click(btn);
    expect(onGenerate).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: '下载' })).toBeNull();
  });

  it('AC-12-6 生成失败提示 ppt.failed（已退回次数），不出现下载', () => {
    const onGenerate = vi.fn();
    render(<GenerateStep status="failed" remaining={2} onGenerate={onGenerate} />);
    const alert = screen.getByRole('alert');
    expect(alert.getAttribute('data-copy-key')).toBe('ppt.failed');
    expect(alert.textContent).toBe('生成失败，已退回次数');
    expect(screen.queryByText('下载')).toBeNull();
    expect(screen.queryByRole('link', { name: '下载' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '重新生成' }));
    expect(onGenerate).toHaveBeenCalledTimes(1);
  });

  it('AC-12-6 生成中显示进度，连点只调用一次 onGenerate', () => {
    const onGenerate = vi.fn();
    const { rerender } = render(
      <GenerateStep status="draft" remaining={2} onGenerate={onGenerate} />,
    );
    const btn = screen.getByRole('button', { name: '生成' });
    fireEvent.click(btn);
    fireEvent.click(btn);
    expect(onGenerate).toHaveBeenCalledTimes(1);
    const progress = screen.getByRole('progressbar', { name: '生成中' });
    expect(progress.getAttribute('aria-live')).toBe('polite');

    rerender(<GenerateStep status="generating" remaining={2} onGenerate={onGenerate} />);
    const busy = disabled('生成');
    expect(screen.getByRole('progressbar', { name: '生成中' }).getAttribute('aria-valuemax')).toBe(
      '180',
    );
    expect(screen.getByRole('progressbar', { name: '生成中' }).getAttribute('aria-live')).toBe(
      'polite',
    );
    fireEvent.click(busy);
    expect(onGenerate).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('下载')).toBeNull();
  });

  it('AC-12-6 生成成功不渲染下载按钮', () => {
    render(<GenerateStep status="succeeded" remaining={1} onGenerate={vi.fn()} />);
    expect(screen.getByText('PPT 已生成')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '下载' })).toBeNull();
    expect(screen.queryByRole('link', { name: '下载' })).toBeNull();
    expect(screen.queryByText('下载')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
