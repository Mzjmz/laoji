'use client';
import type { HTMLAttributes } from 'react';
import { resolveError, type ApiError, type ErrorContext } from '@/lib/errors';
import { t, type CopyKey } from '@/lib/i18n';

/** 其余属性落到根 `<p>`：标准段落属性，以及任意 `data-*`。 */
type PassThrough = HTMLAttributes<HTMLParagraphElement> & {
  [key: `data-${string}`]: string | undefined;
};

type Props = (
  | {
      error: ApiError | null | undefined;
      ctx?: ErrorContext;
      vars?: Record<string, string | number>;
      copyKey?: never;
    }
  | {
      copyKey: CopyKey | null | undefined;
      vars?: Record<string, string | number>;
      error?: never;
      ctx?: never;
    }
) &
  PassThrough & { /** 默认行内红字；body 为正文（14px、ink）。 */ variant?: 'body' };
/** 行内红字，或 variant="body" 的正文。传 ApiError（按对照表解析）或直接传文案 key。 */
export function ErrorText({ className, error, ctx, vars, copyKey, variant, ...rest }: Props) {
  let key: CopyKey | undefined;
  let text: string | undefined;
  if (copyKey) {
    key = copyKey;
    text = t(copyKey, vars);
  } else if (error) {
    const r = resolveError(error, ctx ?? 'default', vars);
    key = r.key;
    text = r.text;
  }
  if (!key) return null;
  const base = variant === 'body' ? 'text-sm text-ink' : 'text-xs text-pink-deep';
  return (
    <p
      data-copy-key={key}
      {...rest}
      role="alert"
      className={className ? `${base} ${className}` : base}
    >
      {text}
    </p>
  );
}
