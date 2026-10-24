'use client';
import * as React from 'react';
import { codePointLength } from '@/lib/code-point-length';
import { cn } from '@/lib/utils';

const base =
  'w-full rounded bg-card px-4 py-2 text-sm text-ink border border-border placeholder:text-fg-3 focus:outline-none focus:shadow-ring-focus aria-[invalid=true]:border-pink-deep';
export const Input = React.forwardRef<
  HTMLInputElement,
  React.InputHTMLAttributes<HTMLInputElement>
>(({ className, ...p }, ref) => <input ref={ref} className={cn(base, 'h-10', className)} {...p} />);
Input.displayName = 'Input';

export interface TextareaProps extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {
  /** 显示「已输入/上限」计数；超限时计数变红（不截断，由表单校验拦截） */
  maxCount?: number;
}
/** 与 Composer 超限门闩同一套：按码点计，不用 UTF-16 length。 */
function codePointCount(value: unknown): number {
  return codePointLength(String(value ?? ''));
}
export const Textarea = React.forwardRef<HTMLTextAreaElement, TextareaProps>(
  ({ className, maxCount, value, defaultValue, onChange, ...p }, ref) => {
    const [len, setLen] = React.useState(codePointCount(value ?? defaultValue ?? ''));
    const n = value !== undefined ? codePointCount(value) : len;
    return (
      <div className="relative">
        <textarea
          ref={ref}
          className={cn(base, 'min-h-32', className)}
          value={value}
          defaultValue={defaultValue}
          onChange={(e) => {
            setLen(codePointCount(e.target.value));
            onChange?.(e);
          }}
          {...p}
        />
        {maxCount !== undefined && (
          <span
            data-testid="char-count"
            className={cn(
              'absolute bottom-2 right-4 text-xs',
              n > maxCount ? 'text-pink-deep' : 'text-fg-3',
            )}
          >
            {n}/{maxCount}
          </span>
        )}
      </div>
    );
  },
);
Textarea.displayName = 'Textarea';
