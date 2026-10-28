'use client';
import { Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { t } from '@/lib/i18n';

function Prefill() {
  const q = useSearchParams();
  return (
    <main className="p-6">
      <h1 className="mb-3 text-base text-ink">新建笔记</h1>
      <p data-testid="prefill-space">{q.get('space_id')}</p>
      <p data-testid="prefill-category">{q.get('category_id')}</p>
      <p data-testid="prefill-card">{q.get('job_card_id')}</p>
      <p data-testid="prefill-item">{q.get('checklist_item_id')}</p>
    </main>
  );
}

/** P06 尚未交付。备战清单「去补笔记」先落到这个预填页。 */
export default function KnowledgeNewPage() {
  return (
    <Suspense
      fallback={
        <p className="p-6 text-sm text-fg-3" data-copy-key="common.loading">
          {t('common.loading')}
        </p>
      }
    >
      <Prefill />
    </Suspense>
  );
}
