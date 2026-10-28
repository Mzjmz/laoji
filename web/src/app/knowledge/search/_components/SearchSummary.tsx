'use client';
/** P07 结果摘要的「问老己」按钮（带上查询词）和每条结果的两位小数分数。地址与 S9「去问 AI」相同：/chat?q= 只预填，不发送。 */
import Link from 'next/link';
import { Button } from '@/components/ui/Button';

/** 与 SearchScreen S9「去问 AI」同一条预填地址。 */
export function askAiHref(q: string): string {
  return `/chat?q=${encodeURIComponent(q)}`;
}

export function SearchSummary({ query, total }: { query: string; total: number }) {
  return (
    <div data-testid="search-result-summary" data-hit-count={total} className="flex justify-end">
      <Button asChild variant="secondary">
        <Link href={askAiHref(query)} data-testid="ask-laoji" data-q={query}>{`问老己「${query}」`}</Link>
      </Button>
    </div>
  );
}

/** P07 结果项分数，固定两位小数。缺分数时留空。 */
export function HitScore({ score }: { score?: number | null }) {
  if (typeof score !== 'number' || !Number.isFinite(score)) return null;
  return (
    <span data-testid="hit-score" className="ml-auto text-xs text-fg-3">
      {score.toFixed(2)}
    </span>
  );
}
