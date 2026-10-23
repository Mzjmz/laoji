'use client';
import * as React from 'react';
import { cn } from '@/lib/utils';
export interface CheckboxProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type'> {
  label?: React.ReactNode;
}
/** 原生 checkbox + token 外观（协议勾选、多选岗位、清单项）。 */
export const Checkbox = React.forwardRef<HTMLInputElement, CheckboxProps>(
  ({ label, className, id, ...p }, ref) => {
    const auto = React.useId();
    const cid = id ?? auto;
    return (
      <label
        htmlFor={cid}
        className={cn('inline-flex cursor-pointer items-center gap-2 text-sm text-ink', className)}
      >
        <input ref={ref} id={cid} type="checkbox" className="h-4 w-4 accent-primary" {...p} />
        {label}
      </label>
    );
  },
);
Checkbox.displayName = 'Checkbox';
