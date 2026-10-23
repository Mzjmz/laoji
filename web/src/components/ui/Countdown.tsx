'use client';
import { useEffect, useState } from 'react';
import { Button, type ButtonProps } from './Button';
/** 发码倒计时按钮（默认 60s）：key 变化或 startAt 变化时重新计时；结束后可点。 */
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
  useEffect(() => {
    setLeft(calc());
    if (!startAt) return;
    const id = setInterval(() => setLeft(calc()), 1000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- calc 只依赖 startAt/seconds
  }, [startAt, seconds]);
  return (
    <Button variant="secondary" disabled={left > 0 || btn.disabled} {...btn}>
      {left > 0 ? runningLabel(left) : label}
    </Button>
  );
}
