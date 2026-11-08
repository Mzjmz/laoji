'use client';
import { useRef, useState } from 'react';
import { t, type CopyKey } from '@/lib/i18n';
import { ErrorText } from './ErrorText';

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
/** 前置校验：类型与 10MB（服务端仍会 magic bytes 校验）。返回错误 key 或 null。 */
export function precheckFile(
  f: File,
  accept: string[],
  tooLargeKey: CopyKey = 'upload.too_large',
): { key: CopyKey; vars?: Record<string, string> } | null {
  const ext = (f.name.split('.').pop() ?? '').toLowerCase();
  if (!accept.includes(ext)) return { key: 'upload.bad_type', vars: { ext } };
  if (f.size > MAX_UPLOAD_BYTES) return { key: tooLargeKey };
  return null;
}
export function UploadZone({
  accept = ['pdf', 'md', 'txt'],
  hint,
  onFile,
  disabled,
  tooLargeKey = 'upload.too_large',
}: {
  accept?: string[];
  hint?: string;
  onFile: (f: File) => void;
  disabled?: boolean;
  /** 超过 10MB 的文案。默认 upload.too_large；头像传 profile.avatar_too_large。 */
  tooLargeKey?: CopyKey;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [err, setErr] = useState<ReturnType<typeof precheckFile>>(null);
  const pick = (f?: File | null) => {
    if (!f) return;
    const e = precheckFile(f, accept, tooLargeKey);
    setErr(e);
    if (!e) onFile(f);
  };
  return (
    <div
      role="button"
      tabIndex={0}
      aria-disabled={disabled}
      onClick={() => !disabled && input.current?.click()}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        if (!disabled) input.current?.click();
      }}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        if (!disabled) pick(e.dataTransfer.files[0]);
      }}
      className="flex flex-col items-center gap-2 rounded border border-dashed border-border bg-muted p-6 text-center"
    >
      <p className="text-sm text-fg-2">{hint ?? t('prep.upload_hint')}</p>
      <input
        ref={input}
        type="file"
        hidden
        data-testid="upload-input"
        accept={accept.map((a) => '.' + a).join(',')}
        onChange={(e) => pick(e.target.files?.[0])}
      />
      {err && <ErrorText copyKey={err.key} vars={err.vars} />}
    </div>
  );
}
