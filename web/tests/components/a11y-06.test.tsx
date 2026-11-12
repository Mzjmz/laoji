// @vitest-environment jsdom
/** A11Y-06：对话框容器去掉浏览器轮廓后，仍用现有焦点环。内部按钮保持可访问名。 */
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { Dialog } from '@/components/ui/Dialog';

afterEach(() => cleanup());

describe('A11Y-06 对话框焦点环', () => {
  it('没有可聚焦子元素时焦点留在对话框，并带 focus-visible 环', () => {
    render(
      <Dialog open onClose={() => undefined} title="提示">
        <p>没有按钮</p>
      </Dialog>,
    );
    const dialog = screen.getByRole('dialog', { name: '提示' });
    expect(document.activeElement).toBe(dialog);
    expect(dialog.className).toContain('focus:outline-none');
    expect(dialog.className).toContain('focus-visible:shadow-ring-focus');
  });

  it('对话框里的按钮仍能按名字找到', () => {
    render(
      <Dialog open onClose={() => undefined} title="提示">
        <button type="button">知道了</button>
      </Dialog>,
    );
    expect(screen.getByRole('button', { name: '知道了' })).toBeTruthy();
    expect(screen.getByRole('dialog', { name: '提示' }).className).toContain(
      'focus-visible:shadow-ring-focus',
    );
  });
});
