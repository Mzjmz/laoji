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
  PassThrough;
/** 行内红字：传 ApiError（按对照表解析）或直接传文案 key + 插值参数。 */
export function ErrorText({ className, error, ctx, vars, copyKey, ...rest }: Props) {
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
  return (
    <p
      data-copy-key={key}
      {...rest}
      role="alert"
      className={className ? `text-xs text-pink-deep ${className}` : 'text-xs text-pink-deep'}
    >
      {text}
    </p>
  );
}
