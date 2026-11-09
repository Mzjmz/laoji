'use client';
import { Suspense, useEffect, useRef } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { remember } from '@/components/prep/model';
import { t } from '@/lib/i18n';
import { prepMatchReturnHref } from '@/lib/prep/links';
import { useComposer } from '../_components/composer';

function OpenEntry() {
  const q = useSearchParams();
  const c = useComposer();
  const spaceId = q.get('space_id') || undefined;
  const categoryId = q.get('category_id') || undefined;
  const targetCategoryId = q.get('target_category_id') || undefined;
  const jobCardId = q.get('job_card_id') || undefined;
  const itemId = q.get('checklist_item_id') || undefined;
  const opened = useRef<string | null>(null);
  const leftPage = useRef(false);

  useEffect(() => {
    if (jobCardId) remember(jobCardId);
  }, [jobCardId]);

  useEffect(() => {
    const key = `${spaceId ?? ''}\n${categoryId ?? ''}\n${targetCategoryId ?? ''}`;
    if (opened.current === key) return;
    opened.current = key;
    if (spaceId || categoryId || targetCategoryId) {
      c.openDrawer({ spaceId, categoryId, targetCategoryId });
    } else c.openDrawer();
  }, [c, spaceId, categoryId, targetCategoryId]);

  // ComposerProvider 在知识库布局上，离开本页外壳还在。开发模式会先卸载再挂上，
  // 所以只在这次卸载没有马上再挂上时关抽屉。
  useEffect(() => {
    leftPage.current = false;
  });
  useEffect(() => {
    const close = c.closeDrawer;
    return () => {
      leftPage.current = true;
      queueMicrotask(() => {
        if (leftPage.current) close();
      });
    };
  }, [c]);

  return (
    <main className="p-6">
      <h1 className="mb-3 text-base text-ink">新建笔记</h1>
      {jobCardId ? (
        <Link
          href={prepMatchReturnHref(jobCardId, itemId)}
          data-testid="prep-return"
          className="text-sm text-primary-deep"
        >
          面试准备
        </Link>
      ) : null}
    </main>
  );
}

/** 备战清单「去补笔记」和「去记录」落到这里。不在用户列表里的空间和分类由录入抽屉丢掉。 */
export default function KnowledgeNewPage() {
  return (
    <Suspense
      fallback={
        <p className="p-6 text-sm text-fg-3" data-copy-key="common.loading">
          {t('common.loading')}
        </p>
      }
    >
      <OpenEntry />
    </Suspense>
  );
}
