'use client';
/** P07 查询框清空。页规「查询框（可清空）」：有输入才出现；点击清空并聚焦，不提交检索。 */
import { useLayoutEffect, useRef } from 'react';
import { iconTarget, touchTarget } from '@/lib/responsive';

/** 页规用词。附录 F 没有单独的清空 key，按钮名用这一词，不另写句子。 */
export const SEARCH_CLEAR_LABEL = '清空';

export function SearchClear({
  value,
  onChange,
}: {
  value: string;
  onChange: (next: string) => void;
}) {
  const pendingFocus = useRef(false);
  useLayoutEffect(() => {
    if (!pendingFocus.current) return;
    pendingFocus.current = false;
    document
      .querySelector<HTMLInputElement>('[data-page="P07"] [data-testid="search-input"]')
      ?.focus();
  }, [value]);
  if (value.length === 0) return null;
  return (
    <button
      type="button"
      data-testid="search-clear"
      aria-label={SEARCH_CLEAR_LABEL}
      className={`${iconTarget} ${touchTarget} text-xs text-fg-3`}
      onClick={() => {
        pendingFocus.current = true;
        onChange('');
      }}
    >
      ×
    </button>
  );
}
