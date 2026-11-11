'use client';
/** 生成中已用时。起点是挂上的时刻。不足一分钟也写 0 分，不设上限。 */
import { useEffect, useRef, useState } from 'react';
import { t } from '@/lib/i18n';

export function elapsedParts(startedAt: number, now: number): { m: number; s: number } {
  const total = Math.max(0, Math.floor((now - startedAt) / 1000));
  return { m: Math.floor(total / 60), s: total % 60 };
}

/** 本组件在生成中挂上，卸下即停。不读准备页未合入的计时。 */
export function useMountedElapsed(): { m: number; s: number } {
  const origin = useRef(Date.now());
  const [now, setNow] = useState(origin.current);
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);
  return elapsedParts(origin.current, now);
}

export function ElapsedLine() {
  const elapsed = useMountedElapsed();
  return <span data-copy-key="common.elapsed">{t('common.elapsed', elapsed)}</span>;
}
