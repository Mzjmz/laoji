// @vitest-environment jsdom
/**
 * Q19-06：抽屉与 Dialog 对齐。打开时焦点在第一个可聚焦元素，
 * Tab / Shift+Tab 在抽屉内循环，Esc 关闭后焦点还给触发按钮。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Drawer } from '@/components/ui/Drawer';

afterEach(() => cleanup());

function Harness() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        打开抽屉
      </button>
      <Drawer open={open} onClose={() => setOpen(false)} title="录入">
        <button type="button" disabled>
          不可用
        </button>
        <button type="button">手写</button>
        <input aria-label="标题" />
        <button type="button">直接保存</button>
      </Drawer>
      <button type="button">抽屉外</button>
    </>
  );
}

/** 真实点击会先聚焦按钮。fireEvent.click 不会，所以这里补上。 */
function openFromTrigger() {
  const trigger = screen.getByRole('button', { name: '打开抽屉' });
  trigger.focus();
  fireEvent.click(trigger);
  return trigger;
}

describe('抽屉焦点', () => {
  it('打开时焦点落在第一个可聚焦元素', () => {
    render(<Harness />);
    openFromTrigger();
    const dialog = screen.getByRole('dialog', { name: '录入' });
    expect(dialog.className).toContain('ml-auto');
    expect(dialog.className).toContain('h-full');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '手写' }));
  });

  it('Tab 从最后一项回到第一项', () => {
    render(<Harness />);
    openFromTrigger();
    const dialog = screen.getByRole('dialog', { name: '录入' });
    screen.getByRole('button', { name: '直接保存' }).focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    const active = document.activeElement;
    expect(active).toBe(screen.getByRole('button', { name: '手写' }));
    expect(dialog.contains(active)).toBe(true);
  });

  it('Shift+Tab 从第一项回到最后一项', () => {
    render(<Harness />);
    openFromTrigger();
    const dialog = screen.getByRole('dialog', { name: '录入' });
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    const active = document.activeElement;
    expect(active).toBe(screen.getByRole('button', { name: '直接保存' }));
    expect(dialog.contains(active)).toBe(true);
  });

  it('Esc 关闭抽屉，焦点还给触发按钮', () => {
    render(<Harness />);
    const trigger = openFromTrigger();
    expect(screen.getByRole('dialog', { name: '录入' })).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: '录入' })).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('没有可聚焦子元素时焦点留在抽屉上，Tab 被拦住', () => {
    function Empty() {
      const [open, setOpen] = useState(true);
      return (
        <>
          <button type="button">抽屉外</button>
          <Drawer open={open} onClose={() => setOpen(false)} title="录入">
            <p>没有按钮</p>
          </Drawer>
        </>
      );
    }
    render(<Empty />);
    const dialog = screen.getByRole('dialog', { name: '录入' });
    expect(document.activeElement).toBe(dialog);
    const event = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    document.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(dialog);
  });
});
