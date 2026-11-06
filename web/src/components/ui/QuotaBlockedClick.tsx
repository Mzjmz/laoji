'use client';

import type { ReactNode } from 'react';
import { track } from '@/lib/track';

/**
 * 附录 D `quota_blocked_click` 的 key。
 * 岗位解析用 jobprep；押题、PPT、整理用配额键。
 */
export type QuotaBlockKey = 'jobprep' | 'questions_daily' | 'ppt_daily' | 'organize_daily';

/**
 * `disabled` 按钮收不到 click。次数用尽时按钮保持 disabled（Button 的 disabled:opacity-50 置灰，
 * 并加 pointer-events-none），点击落到这层再上报。次数未用尽时不报。
 * 即将开放的灰步不要包这层。
 */
export function QuotaBlockedClick({
  blocked,
  quotaKey,
  children,
}: {
  blocked: boolean;
  quotaKey: QuotaBlockKey;
  children: ReactNode;
}) {
  return (
    <span
      className="inline-flex"
      onClick={() => {
        if (blocked) track('quota_blocked_click', { key: quotaKey });
      }}
    >
      {children}
    </span>
  );
}
