'use client';
import { resolveError, type ApiError, type ErrorContext } from '@/lib/errors';
import { t, type CopyKey } from '@/lib/i18n';

type Props =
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
    };
/** 行内红字：传 ApiError（按对照表解析）或直接传文案 key + 插值参数。 */
export function ErrorText(p: Props) {
  let key: CopyKey | undefined;
  let text: string | undefined;
  if (p.copyKey) {
    key = p.copyKey;
    text = t(p.copyKey, p.vars);
  } else if (p.error) {
    const r = resolveError(p.error, p.ctx ?? 'default', p.vars);
    key = r.key;
    text = r.text;
  }
  if (!key) return null;
  return (
    <p role="alert" data-copy-key={key} className="text-xs text-pink-deep">
      {text}
    </p>
  );
}
