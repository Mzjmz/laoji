// @vitest-environment jsdom
/**
 * T43-11：Dialog、Drawer、Checkbox、Countdown 的共享无障碍约定。
 * Dialog / Drawer：role=dialog、aria-modal、aria-labelledby、焦点陷阱、Esc 后焦点回触发器。
 * Checkbox：原生 checkbox，选中状态走 checked。
 * Countdown：秒数 aria-live=off，结束时 polite 一次。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useState, type ComponentType } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Checkbox } from '@/components/ui/Checkbox';
import { Countdown } from '@/components/ui/Countdown';
import { Dialog, type DialogProps } from '@/components/ui/Dialog';
import { Drawer } from '@/components/ui/Drawer';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

type Layer = ComponentType<Omit<DialogProps, 'variant'>>;

function Harness({ Layer }: { Layer: Layer }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        打开
      </button>
      <Layer open={open} onClose={() => setOpen(false)} title="录入">
        <button type="button">手写</button>
        <button type="button">直接保存</button>
      </Layer>
      <button type="button">外面</button>
    </>
  );
}

/** fireEvent.click 不会聚焦，先 focus 再点，才能在关闭后把焦点还回来。 */
function openFromTrigger() {
  const trigger = screen.getByRole('button', { name: '打开' });
  trigger.focus();
  fireEvent.click(trigger);
  return trigger;
}

describe.each([
  ['对话框', Dialog],
  ['抽屉', Drawer],
] as const)('%s', (_name, Layer) => {
  it('有 role=dialog、aria-modal 和 aria-labelledby', () => {
    render(<Harness Layer={Layer} />);
    openFromTrigger();
    const dialog = screen.getByRole('dialog', { name: '录入' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    const label = dialog.getAttribute('aria-labelledby');
    expect(label).toBeTruthy();
    expect(document.getElementById(label!)?.textContent).toBe('录入');
    if (Layer === Drawer) {
      expect(dialog.className).toContain('ml-auto');
      expect(dialog.className).toContain('h-full');
    }
  });

  it('Tab 在框内循环，到不了外面', () => {
    render(<Harness Layer={Layer} />);
    openFromTrigger();
    const dialog = screen.getByRole('dialog', { name: '录入' });
    const first = screen.getByRole('button', { name: '手写' });
    const last = screen.getByRole('button', { name: '直接保存' });
    expect(document.activeElement).toBe(first);
    last.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(first);
    expect(dialog.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(screen.getByRole('button', { name: '外面' }));
  });

  it('焦点在外面时 Tab 拉回框内', () => {
    render(<Harness Layer={Layer} />);
    openFromTrigger();
    screen.getByRole('button', { name: '外面' }).focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '手写' }));
    screen.getByRole('button', { name: '外面' }).focus();
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '直接保存' }));
  });

  it('Esc 关闭后焦点回到触发按钮', () => {
    render(<Harness Layer={Layer} />);
    const trigger = openFromTrigger();
    expect(screen.getByRole('dialog', { name: '录入' })).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});

describe('对话框名字', () => {
  it('没有 title 时 aria-labelledby 用调用方给出的 id', () => {
    render(
      <>
        <p id="delete-space-label">删除空间</p>
        <Dialog open onClose={() => {}} labelId="delete-space-label">
          <button type="button">取消</button>
        </Dialog>
      </>,
    );
    const dialog = screen.getByRole('dialog', { name: '删除空间' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.getAttribute('aria-labelledby')).toBe('delete-space-label');
  });

  it('Esc 只关最上层，焦点回到打开它的按钮', () => {
    function Nested() {
      const [outer, setOuter] = useState(true);
      const [inner, setInner] = useState(false);
      return (
        <Dialog open={outer} onClose={() => setOuter(false)} title="编辑岗位卡">
          <button type="button" onClick={() => setInner(true)}>
            删除简历
          </button>
          <Dialog open={inner} onClose={() => setInner(false)} title="删除这份简历？">
            <button type="button">取消</button>
          </Dialog>
        </Dialog>
      );
    }
    render(<Nested />);
    const opener = screen.getByRole('button', { name: '删除简历' });
    opener.focus();
    fireEvent.click(opener);
    expect(screen.getByRole('dialog', { name: '删除这份简历？' })).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '取消' }));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: '删除这份简历？' })).toBeNull();
    expect(screen.getByRole('dialog', { name: '编辑岗位卡' })).toBeTruthy();
    expect(document.activeElement).toBe(opener);
  });
});

describe('Checkbox', () => {
  it('是原生 checkbox，选中状态跟着点击变化', () => {
    render(<Checkbox label="引用知识库" />);
    const box = screen.getByRole('checkbox', { name: '引用知识库' }) as HTMLInputElement;
    expect(box.tagName).toBe('INPUT');
    expect(box.type).toBe('checkbox');
    expect(box.getAttribute('role')).toBeNull();
    expect(box.checked).toBe(false);
    fireEvent.click(box);
    expect(box.checked).toBe(true);
  });

  it('受控 checked 就是无障碍选中状态，传入的 aria-checked 不盖住它', () => {
    const { rerender } = render(
      <Checkbox label="引用知识库" checked={false} aria-checked onChange={() => {}} />,
    );
    const box = screen.getByRole('checkbox', { name: '引用知识库' }) as HTMLInputElement;
    expect(box.checked).toBe(false);
    expect(box.getAttribute('aria-checked')).toBeNull();
    rerender(<Checkbox label="引用知识库" checked aria-checked={false} onChange={() => {}} />);
    const next = screen.getByRole('checkbox', { name: '引用知识库' }) as HTMLInputElement;
    expect(next.checked).toBe(true);
    expect(next.getAttribute('aria-checked')).toBeNull();
  });

  it('没有可见 label 时用 aria-label 作为名字', () => {
    render(<Checkbox aria-label="选择第 1 条" />);
    const box = screen.getByRole('checkbox', { name: '选择第 1 条' }) as HTMLInputElement;
    expect(box.type).toBe('checkbox');
  });
});

describe('Countdown', () => {
  it('未开始时不播报', () => {
    render(<Countdown startAt={null} label="获取验证码" />);
    const button = screen.getByRole('button', { name: '获取验证码' }) as HTMLButtonElement;
    expect(button.getAttribute('aria-live')).toBe('off');
    expect(button.disabled).toBe(false);
    expect(document.querySelector('[aria-live="polite"]')?.textContent).toBe('');
  });

  it('秒数变化保持 aria-live=off，结束时 polite 说一次 label', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    const startAt = Date.now();
    render(<Countdown seconds={3} startAt={startAt} label="获取验证码" aria-live="assertive" />);
    const button = screen.getByRole('button') as HTMLButtonElement;
    const live = document.querySelector('[aria-live="polite"]');
    expect(button.getAttribute('aria-live')).toBe('off');
    expect(button.textContent).toBe('3s 后重新获取');
    expect(button.disabled).toBe(true);
    expect(live?.textContent).toBe('');

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(button.textContent).toBe('2s 后重新获取');
    expect(button.getAttribute('aria-live')).toBe('off');
    expect(live?.textContent).toBe('');

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(button.textContent).toBe('1s 后重新获取');
    expect(live?.textContent).toBe('');

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(button.textContent).toBe('获取验证码');
    expect(button.getAttribute('aria-live')).toBe('off');
    expect(button.disabled).toBe(false);
    expect(live?.getAttribute('aria-live')).toBe('polite');
    expect(live?.textContent).toBe('获取验证码');

    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(button.textContent).toBe('获取验证码');
    expect(live?.textContent).toBe('获取验证码');
  });
});
