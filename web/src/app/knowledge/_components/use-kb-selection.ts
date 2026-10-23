'use client';
/** P04 当前空间 / 分类：放在 URL（?space=&cat=），刷新和分享都能保持；未指定空间时取第一个。 */
import { useSearchParams } from 'next/navigation';
import type { Space } from '@/lib/knowledge/api';

export const kbHref = (spaceId?: string, categoryId?: string) => {
  const q = new URLSearchParams();
  if (spaceId) q.set('space', spaceId);
  if (categoryId) q.set('cat', categoryId);
  const s = q.toString();
  return s ? `/knowledge?${s}` : '/knowledge';
};

export function useKbSelection(spaces: Space[] | undefined) {
  const sp = useSearchParams();
  const wanted = sp?.get('space') ?? undefined;
  const space = spaces?.find((s) => s.id === wanted) ?? spaces?.[0];
  return { space, spaceId: space?.id, categoryId: sp?.get('cat') ?? undefined };
}
