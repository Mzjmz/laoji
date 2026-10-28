/**
 * jsdom 不做布局，窄屏用例不断言 scrollWidth。
 * 只锁宽度 class，并在 360/375/390 下走页面结构。真实视口留给 Playwright。
 */
import { act } from '@testing-library/react';
import { expect } from 'vitest';

export const NARROW_WIDTHS = [360, 375, 390] as const;

/** 任意值 w-[…] / min-w-[…]、w-96 及以上、以及除 min-w-0 / min-w-11 以外的 min-w-*。
 * min-w-11 是 44px 触控下限（底部导航），不是把 360 宽撑出屏的固定宽度。 */
export const FIXED_WIDTH = /\b(min-)?w-\[|\bw-(9[6-9]|\d{3,})\b|\bmin-w-(?!0\b|11\b)/;

export function setViewport(width: number) {
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    writable: true,
    value: width,
  });
  act(() => {
    window.dispatchEvent(new Event('resize'));
  });
}

export function assertNoFixedWidth() {
  for (const el of document.body.querySelectorAll('*')) {
    const cls = el.getAttribute('class') ?? '';
    expect(cls, `<${el.tagName.toLowerCase()} class="${cls}">`).not.toMatch(FIXED_WIDTH);
  }
}

export function assertNarrow(el: Element | null) {
  expect(el).toBeTruthy();
  const cls = el?.getAttribute('class') ?? '';
  expect(cls).toContain('w-full');
  expect(cls).toContain('min-w-0');
  expect(cls).toContain('overflow-x-hidden');
}
