'use client';
/**
 * T85-03 整理进行中：三颗加载珠 + organize.running。
 * phase 留给 T85-C07 的失败 / 排队；本单只渲染 running，其余返回 null，后合入的单负责补分支。
 */
import { useEffect, useState } from 'react';
import { t } from '@/lib/i18n';

/** 已等待的分和秒。不足一分钟也是 0 分。不设时长上限。 */
export function elapsedParts(startedAt: string, now: number): { m: number; s: number } {
  const start = Date.parse(startedAt);
  if (!Number.isFinite(start)) return { m: 0, s: 0 };
  const total = Math.max(0, Math.floor((now - start) / 1000));
  return { m: Math.floor(total / 60), s: total % 60 };
}

export function useElapsed(startedAt: string | null): { m: number; s: number } {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!startedAt) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [startedAt]);
  if (!startedAt) return { m: 0, s: 0 };
  return elapsedParts(startedAt, now);
}

export type OrganizeActivityPhase = 'running' | 'failed' | 'queued';

const bead =
  'inline-block h-2 w-2 shrink-0 rounded-pill animate-bead-hop motion-reduce:animate-none';

/** 静止时三颗都在；reduced-motion 关掉跳动。样式对齐准备页加载珠。 */
export function OrganizeBeads() {
  return (
    <span className="inline-flex items-center gap-2" data-loading-dots="" aria-hidden="true">
      <span data-bead="blue" className={`${bead} bg-blue`} />
      <span data-bead="pink" className={`${bead} bg-pink`} style={{ animationDelay: '0.15s' }} />
      <span data-bead="orange" className={`${bead} bg-orange`} style={{ animationDelay: '0.3s' }} />
    </span>
  );
}

export function OrganizeActivity({ phase }: { phase: OrganizeActivityPhase }) {
  if (phase !== 'running') return null;
  return (
    <span
      data-testid="organize-running"
      role="status"
      aria-live="polite"
      aria-busy="true"
      className="inline-flex min-w-0 items-center gap-2 text-xs text-fg-2"
    >
      <OrganizeBeads />
      <span data-copy-key="organize.running">{t('organize.running')}</span>
    </span>
  );
}
