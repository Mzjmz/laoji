'use client';
/**
 * T85-03 整理进行中：三颗加载珠 + organize.running。
 * phase 留给 T85-C07 的失败 / 排队；本单只渲染 running，其余返回 null，后合入的单负责补分支。
 */
import { t } from '@/lib/i18n';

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
