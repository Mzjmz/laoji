// @vitest-environment jsdom
/** AC-12-2 / AC-12-4 / AC-G-11。上移下移交给 onChange；2/31 页 S21 用 ppt.pages_range；标题 41、要点 81 码点用 common.too_long 拒绝。 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  OUTLINE_POINT_MAX,
  OUTLINE_TITLE_MAX,
  OutlineStep,
  type OutlinePage,
} from '@/components/ppt/OutlineStep';
import { t } from '@/lib/i18n';

const SMILE = '\u{1F600}';
const FAMILY = '\u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}';
const nextName = '下一步：选模板';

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
}: {
  initial: OutlinePage[];
  onChange?: (outline: OutlinePage[]) => void;
  onNext?: () => void;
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
    />
  );
}

function button(name: string): HTMLButtonElement {
  return screen.getByRole('button', { name }) as HTMLButtonElement;
}
function box(name: string): HTMLInputElement {
  return screen.getByRole('textbox', { name }) as HTMLInputElement;
}

function expectOpen(n: number) {
  const onNext = vi.fn();
  const view = render(<Harness initial={pages(n)} onNext={onNext} />);
  expect(button(nextName).disabled).toBe(false);
  expect(screen.queryByText(t('ppt.pages_range'))).toBeNull();
  expect(document.querySelector('[data-cell="S21"]')).toBeNull();
  fireEvent.click(button(nextName));
  expect(onNext).toHaveBeenCalledTimes(1);
  view.unmount();
}

function expectBlocked(onNext: ReturnType<typeof vi.fn>) {
  expect(button(nextName).disabled).toBe(true);
  const hint = screen.getByText(t('ppt.pages_range'));
  expect(hint.getAttribute('data-copy-key')).toBe('ppt.pages_range');
  expect(hint.closest('[data-cell="S21"]')).toBeTruthy();
  fireEvent.click(button(nextName));
  expect(onNext).not.toHaveBeenCalled();
}

describe('大纲步骤', () => {
  it('AC-12-2 上移下移把整页顺序交给 onChange，刷新后顺序还在', () => {
    const seen: OutlinePage[][] = [];
    const initial: OutlinePage[] = [
      { title: '甲', points: ['a1', 'a2'] },
      { title: '乙', points: ['b1', 'b2'] },
      { title: '丙', points: ['c1', 'c2'] },
    ];
    const view = render(<Harness initial={initial} onChange={(next) => seen.push(next)} />);
    fireEvent.click(button('下移第1页'));
    fireEvent.click(button('上移第3页'));
    const last = seen.at(-1)!;
    expect(last).toEqual([
      { title: '乙', points: ['b1', 'b2'] },
      { title: '丙', points: ['c1', 'c2'] },
      { title: '甲', points: ['a1', 'a2'] },
    ]);
    view.unmount();
    render(<Harness initial={last} />);
    expect([box('第1页标题').value, box('第2页标题').value, box('第3页标题').value]).toEqual([
      '乙',
      '丙',
      '甲',
    ]);
    expect(box('第1页要点1').value).toBe('b1');
    expect(box('第3页要点2').value).toBe('a2');
  });

  it('AC-12-2 添加页在末尾，删除一页后其余页顺序前移', () => {
    const seen: OutlinePage[][] = [];
    render(
      <Harness
        initial={[
          { title: '甲', points: ['a1', 'a2'] },
          { title: '乙', points: ['b1', 'b2'] },
          { title: '丙', points: ['c1', 'c2'] },
        ]}
        onChange={(next) => seen.push(next)}
      />,
    );
    fireEvent.click(button('添加页'));
    expect(seen.at(-1)!.map((page) => page.title)).toEqual(['甲', '乙', '丙', '']);
    expect(seen.at(-1)!.at(-1)).toEqual({ title: '', points: ['', ''] });
    fireEvent.click(button('删除第2页'));
    expect(seen.at(-1)!.map((page) => page.title)).toEqual(['甲', '丙', '']);
    expect(seen.at(-1)!.map((page) => page.points[0])).toEqual(['a1', 'c1', '']);
  });

  it('AC-12-2 首尾页的越界移动无效，页面上没有拖拽', () => {
    const seen: OutlinePage[][] = [];
    render(<Harness initial={pages(3)} onChange={(next) => seen.push(next)} />);
    expect(button('上移第1页').disabled).toBe(true);
    expect(button('下移第3页').disabled).toBe(true);
    fireEvent.click(button('上移第1页'));
    fireEvent.click(button('下移第3页'));
    expect(seen).toEqual([]);
    expect(document.querySelector('[draggable="true"]')).toBeNull();
  });

  it('AC-12-4 3 页时下一步可点，且没有 S21', () => expectOpen(3));

  it('AC-12-4 30 页时下一步可点，且没有 S21', () => expectOpen(30));

  it('AC-12-4 删到 2 页时下一步置灰，并提示 S21 ppt.pages_range', () => {
    const onNext = vi.fn();
    render(<Harness initial={pages(3)} onNext={onNext} />);
    fireEvent.click(button('删除第3页'));
    expectBlocked(onNext);
  });

  it('AC-12-4 加到 31 页时下一步置灰，并提示 S21 ppt.pages_range', () => {
    const onNext = vi.fn();
    render(<Harness initial={pages(30)} onNext={onNext} />);
    fireEvent.click(button('添加页'));
    expectBlocked(onNext);
  });

  it('AC-G-11 大纲标题 40 个码点可写入，第 41 个码点拒绝', () => {
    expect(OUTLINE_TITLE_MAX).toBe(40);
    const seen: OutlinePage[][] = [];
    const onNext = vi.fn();
    render(<Harness initial={pages(3)} onChange={(next) => seen.push(next)} onNext={onNext} />);
    const ok = `${'标'.repeat(39)}${SMILE}`;
    const bad = `${ok}标`;
    expect([...ok].length).toBe(40);
    expect(ok.length).toBe(41);
    expect([...bad].length).toBe(41);
    fireEvent.change(box('第1页标题'), { target: { value: ok } });
    expect(seen.at(-1)![0].title).toBe(ok);
    const calls = seen.length;
    fireEvent.change(box('第1页标题'), { target: { value: bad } });
    expect(seen).toHaveLength(calls);
    expect(box('第1页标题').value).toBe(bad);
    expect(screen.getByText(t('common.too_long')).getAttribute('data-copy-key')).toBe(
      'common.too_long',
    );
    expect(button(nextName).disabled).toBe(true);
    fireEvent.click(button(nextName));
    expect(onNext).not.toHaveBeenCalled();
    fireEvent.change(box('第1页标题'), { target: { value: ok } });
    expect(seen.at(-1)![0].title).toBe(ok);
    expect(button(nextName).disabled).toBe(false);
  });

  it('AC-G-11 要点 80 个码点可写入，第 81 个码点拒绝', () => {
    expect(OUTLINE_POINT_MAX).toBe(80);
    const seen: OutlinePage[][] = [];
    const onNext = vi.fn();
    render(<Harness initial={pages(3)} onChange={(next) => seen.push(next)} onNext={onNext} />);
    const ok = FAMILY.repeat(16);
    const bad = `${ok}点`;
    expect([...ok].length).toBe(80);
    expect(ok.length).toBe(128);
    expect([...bad].length).toBe(81);
    fireEvent.change(box('第1页要点1'), { target: { value: ok } });
    expect(seen.at(-1)![0].points[0]).toBe(ok);
    const calls = seen.length;
    fireEvent.change(box('第1页要点1'), { target: { value: bad } });
    expect(seen).toHaveLength(calls);
    expect(box('第1页要点1').value).toBe(bad);
    expect(screen.getByText(t('common.too_long')).getAttribute('data-copy-key')).toBe(
      'common.too_long',
    );
    expect(button(nextName).disabled).toBe(true);
    fireEvent.click(button(nextName));
    expect(onNext).not.toHaveBeenCalled();
  });
});
