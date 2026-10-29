'use client';
import { useEffect, useState } from 'react';
import { Button, type ButtonProps } from './Button';
/** 发码倒计时按钮（默认 60s）：key 变化或 startAt 变化时重新计时；结束后可点。
 * 秒数放在 aria-live=off 上，不逐秒播报。归零时 polite 说一次 label。 */
export function Countdown({
  seconds = 60,
  startAt,
  label,
  runningLabel = (s: number) => `${s}s 后重新获取`,
  ...btn
}: {
  seconds?: number;
  startAt: number | null;
  label: string;
  runningLabel?: (s: number) => string;
} & ButtonProps) {
  const calc = () =>
    startAt ? Math.max(0, seconds - Math.floor((Date.now() - startAt) / 1000)) : 0;
  const [left, setLeft] = useState(calc);
  const [done, setDone] = useState('');
  useEffect(() => {
    const next = calc();
    setLeft(next);
    if (!startAt || next <= 0) return;
    setDone('');
    const id = setInterval(() => {
      const n = calc();
      setLeft(n);
      if (n > 0) return;
      clearInterval(id);
      setDone(label);
    }, 1000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- calc 只依赖 startAt/seconds/label
  }, [startAt, seconds, label]);
  return (
    <>
      <Button variant="secondary" disabled={left > 0 || btn.disabled} {...btn} aria-live="off">
        {left > 0 ? runningLabel(left) : label}
      </Button>
      <span className="sr-only" aria-live="polite">
        {done}
      </span>
    </>
  );
}
