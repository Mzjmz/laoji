'use client';

import { Dialog, type DialogProps } from './Dialog';

/** 右侧抽屉（P06 录入等）。焦点、Tab 循环、Esc、关闭后还给触发元素，与 Dialog 同一套。 */
export function Drawer(props: Omit<DialogProps, 'variant'>) {
  return <Dialog {...props} variant="drawer" />;
}
