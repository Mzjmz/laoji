'use client';
import * as React from 'react';
import { cn } from '@/lib/utils';
export interface CheckboxProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type'> {
  label?: React.ReactNode;
}
/** 原生 checkbox + token 外观（协议勾选、多选岗位、清单项）。选中状态以 checked 为准。 */
export const Checkbox = React.forwardRef<HTMLInputElement, CheckboxProps>(
  ({ label, className, id, ...p }, ref) => {
    const auto = React.useId();
    const cid = id ?? auto;
    // aria-checked 会盖住原生 checked，读屏和点击会对不上。
    delete p['aria-checked'];
    return (
      <label
        htmlFor={cid}
        className={cn('inline-flex cursor-pointer items-center gap-2 text-sm text-ink', className)}
      >
        <input ref={ref} id={cid} className="h-4 w-4 accent-primary" {...p} type="checkbox" />
        {label}
      </label>
    );
  },
);
Checkbox.displayName = 'Checkbox';
