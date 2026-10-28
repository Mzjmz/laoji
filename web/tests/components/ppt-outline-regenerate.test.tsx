// @vitest-environment jsdom
/** P13 第 2 步「重新生成」「下一步：选模板」。AC-12-3 已改内容留到确认。失败用 ppt.failed。 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { OutlineStep, type OutlinePage } from '@/components/ppt/OutlineStep';
import { t } from '@/lib/i18n';

const nextName = '下一步：选模板';
const againName = '重新生成';

afterEach(() => cleanup());

function pages(n: number): OutlinePage[] {
  return Array.from({ length: n }, (_, i) => ({
    title: `页${i + 1}`,
    points: [`${i + 1}甲`, `${i + 1}乙`],
  }));
}

function Harness({
  initial,
  onChange,
  onNext,
  onRegenerate,
}: {
  initial: OutlinePage[];
  onChange?: (outline: OutlinePage[]) => void;
  onNext?: () => void;
  onRegenerate?: () => Promise<void>;
}) {
  const [outline, setOutline] = useState(initial);
  return (
    <OutlineStep
      outline={outline}
      onChange={(next) => {
        setOutline(next);
        onChange?.(next);
      }}
      onNext={onNext ?? (() => undefined)}
      onRegenerate={onRegenerate}
    />
  );
}

function button(name: string): HTMLButtonElement {
  return screen.getByRole('button', { name }) as HTMLButtonElement;
}

function box(name: string): HTMLInputElement {
  return screen.getByRole('textbox', { name }) as HTMLInputElement;
}

function deferred() {
  let resolveRun: () => void = () => undefined;
  let rejectRun: (reason?: unknown) => void = () => undefined;
  const onRegenerate = vi.fn(
    () =>
      new Promise<void>((resolve, reject) => {
        resolveRun = resolve;
        rejectRun = reject;
      }),
  );
  return {
    onRegenerate,
    resolveRun: () => resolveRun(),
    rejectRun: (reason?: unknown) => rejectRun(reason),
  };
}

describe('大纲重新生成', () => {
  it('AC-12-3 P13 第 2 步没有 onRegenerate 时不显示重新生成，下一步仍是选模板', () => {
    render(<Harness initial={pages(3)} />);
    expect(screen.queryByRole('button', { name: againName })).toBeNull();
    expect(button(nextName).disabled).toBe(false);
    expect(screen.queryByText(t('ppt.failed'))).toBeNull();
  });

  it('AC-12-3 P13 第 2 步点击重新生成只调用一次，下一步是选模板', async () => {
    const seen: OutlinePage[][] = [];
    const gate = deferred();
    render(
      <Harness
        initial={pages(3)}
        onChange={(next) => seen.push(next)}
        onRegenerate={gate.onRegenerate}
      />,
    );
    fireEvent.change(box('第1页标题'), { target: { value: '改过的标题' } });
    const writes = seen.length;
    expect(button(nextName).textContent).toBe(nextName);
    fireEvent.click(button(againName));
    expect(gate.onRegenerate).toHaveBeenCalledTimes(1);
    gate.resolveRun();
    await waitFor(() => expect(button(againName).disabled).toBe(false));
    expect(gate.onRegenerate).toHaveBeenCalledTimes(1);
    expect(seen).toHaveLength(writes);
    expect(box('第1页标题').value).toBe('改过的标题');
    expect(screen.queryByText(t('ppt.failed'))).toBeNull();
  });

  it('AC-12-3 P13 第 2 步重新生成进行中按钮置灰，连点不再调用', async () => {
    const gate = deferred();
    render(<Harness initial={pages(3)} onRegenerate={gate.onRegenerate} />);
    const again = button(againName);
    fireEvent.click(again);
    fireEvent.click(again);
    expect(gate.onRegenerate).toHaveBeenCalledTimes(1);
    expect(again.disabled).toBe(true);
    gate.resolveRun();
    await waitFor(() => expect(button(againName).disabled).toBe(false));
    expect(gate.onRegenerate).toHaveBeenCalledTimes(1);
  });

  it('AC-12-3 P13 第 2 步重新生成失败显示 ppt.failed', async () => {
    const gate = deferred();
    render(<Harness initial={pages(3)} onRegenerate={gate.onRegenerate} />);
    fireEvent.click(button(againName));
    expect(screen.queryByText(t('ppt.failed'))).toBeNull();
    gate.rejectRun(new Error('outline failed'));
    const alert = await screen.findByRole('alert');
    expect(alert.getAttribute('data-copy-key')).toBe('ppt.failed');
    expect(alert.textContent).toBe(t('ppt.failed'));
    await waitFor(() => expect(button(againName).disabled).toBe(false));
    expect(gate.onRegenerate).toHaveBeenCalledTimes(1);
  });

  it('AC-12-3 已改的大纲留到点下一步确认，重新生成失败也不清掉', async () => {
    const seen: OutlinePage[][] = [];
    const onNext = vi.fn();
    const gate = deferred();
    render(
      <Harness
        initial={pages(3)}
        onChange={(next) => seen.push(next)}
        onNext={onNext}
        onRegenerate={gate.onRegenerate}
      />,
    );
    fireEvent.change(box('第1页标题'), { target: { value: '改过的标题' } });
    expect(seen.at(-1)?.[0]?.title).toBe('改过的标题');
    const writes = seen.length;
    fireEvent.click(button(againName));
    gate.rejectRun(new Error('outline failed'));
    const alert = await screen.findByRole('alert');
    expect(alert.getAttribute('data-copy-key')).toBe('ppt.failed');
    expect(box('第1页标题').value).toBe('改过的标题');
    expect(seen).toHaveLength(writes);
    expect(onNext).not.toHaveBeenCalled();
    fireEvent.click(button(nextName));
    expect(onNext).toHaveBeenCalledTimes(1);
    expect(box('第1页标题').value).toBe('改过的标题');
    expect(seen.at(-1)?.[0]?.title).toBe('改过的标题');
  });
});
