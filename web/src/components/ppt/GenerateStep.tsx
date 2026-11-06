'use client';

import { useEffect, useRef, useState } from 'react';
import type { components } from '@/api/generated/schema';
import { Button } from '@/components/ui/Button';
import { ErrorText } from '@/components/ui/ErrorText';
import { QuotaBlockedClick } from '@/components/ui/QuotaBlockedClick';
import { QUOTA_LABEL } from '@/lib/api/hooks';

export type GenerateStatus = components['schemas']['PptProject']['status'];

/**
 * 第 4 步。status / remaining / onGenerate。
 * 不渲染下载按钮（Q12-18）。失败用 ppt.failed（已退回次数）。
 * 第一次点击后锁住，直到 status 离开 generating，挡住连点。
 */
export function GenerateStep({
  status,
  remaining,
  onGenerate,
}: {
  status: GenerateStatus;
  remaining: number;
  onGenerate: () => void;
}) {
  const lock = useRef(false);
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (status === 'generating') return;
    lock.current = false;
    setHeld(false);
  }, [status]);

  const exhausted = remaining <= 0;
  const generating = status === 'generating' || held;
  const request = () => {
    if (lock.current || status === 'generating' || exhausted) return;
    lock.current = true;
    setHeld(true);
    onGenerate();
  };
  const again = status === 'failed' || status === 'succeeded';

  return (
    <section
      aria-label="生成 PPT"
      data-testid="ppt-generate-step"
      data-status={status}
      className="rounded bg-card p-4 shadow-card"
    >
      <h2 className="text-base text-ink">生成</h2>
      {generating && (
        <div
          role="progressbar"
          aria-label="生成中"
          aria-live="polite"
          aria-valuemin={0}
          aria-valuemax={180}
          aria-busy="true"
          className="mt-3 h-2 rounded-pill bg-primary"
        />
      )}
      {status === 'succeeded' && <p className="mt-3 text-sm text-ink">PPT 已生成</p>}
      {status === 'failed' && <ErrorText copyKey="ppt.failed" />}
      {exhausted && <ErrorText copyKey="quota.exhausted" vars={{ 功能: QUOTA_LABEL.ppt_daily }} />}
      <QuotaBlockedClick blocked={exhausted} quotaKey="ppt_daily">
        <Button
          type="button"
          className={exhausted ? 'pointer-events-none mt-3 min-h-11' : 'mt-3 min-h-11'}
          disabled={generating || exhausted}
          onClick={request}
        >
          {again ? '重新生成' : '生成'}
        </Button>
      </QuotaBlockedClick>
    </section>
  );
}
