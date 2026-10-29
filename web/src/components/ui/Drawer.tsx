'use client';

import { Dialog, type DialogProps } from './Dialog';

/** 右侧抽屉（P06 录入等）。role=dialog、aria-modal、aria-labelledby、焦点陷阱、Esc 关闭后焦点还给触发元素，与 Dialog 同一套。 */
export function Drawer(props: Omit<DialogProps, 'variant'>) {
  return <Dialog {...props} variant="drawer" />;
}
