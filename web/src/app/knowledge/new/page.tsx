'use client';
import { Suspense, useEffect, useRef } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { remember } from '@/components/prep/model';
import { POLL_MS } from '@/lib/api/hooks';
import { t } from '@/lib/i18n';
import { listUnconfirmedOrganize, type UnconfirmedOrganize } from '@/lib/knowledge/api';
import { prepMatchReturnHref } from '@/lib/prep/links';
import { useComposer } from '../_components/composer';
import { pendingToSession, pickRecoverable } from '../_components/pending-organize';

function OpenEntry() {
  const q = useSearchParams();
  const c = useComposer();
  const spaceId = q.get('space_id') || undefined;
  const categoryId = q.get('category_id') || undefined;
  const targetCategoryId = q.get('target_category_id') || undefined;
  const jobCardId = q.get('job_card_id') || undefined;
  const itemId = q.get('checklist_item_id') || undefined;
  const leftPage = useRef(false);
  const composerRef = useRef(c);
  composerRef.current = c;

  useEffect(() => {
    if (jobCardId) remember(jobCardId);
  }, [jobCardId]);

  // 先问服务端。成功走对比；running / failed 把原文放回录入。
  // c 每次状态变化都会换身份，不能放进依赖，否则 setSession 会取消这次请求。
  useEffect(() => {
    let cancel = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let keepRunning = false;
    let seen = '';

    const apply = (pending: UnconfirmedOrganize | null) => {
      const api = composerRef.current;
      if (!pending?.task_id) {
        api.setOrganizeRestore(null);
        api.setSession(null);
        api.setResultInDrawer(false);
        if (spaceId || categoryId || targetCategoryId) {
          api.openDrawer({ spaceId, categoryId, targetCategoryId });
        } else api.openDrawer();
        return;
      }
      const session = pendingToSession(pending);
      const status = pending.status ?? 'succeeded';
      const prefill = {
        text: session.text ?? '',
        spaceId: session.spaceId || undefined,
        categoryId: session.categoryId,
      };
      if (status === 'running' || status === 'failed') {
        api.openDrawer(prefill);
        api.setSession(null);
        api.setResultInDrawer(false);
        api.setOrganizeRestore({
          phase: status,
          taskId: pending.task_id,
          startedAt: pending.created_at,
          ...(status === 'failed' ? { errorKey: pending.error } : {}),
        });
        return;
      }
      api.setOrganizeRestore(null);
      api.openDrawer(prefill);
      api.setSession(session);
      api.setResultInDrawer(true);
    };

    const tick = async () => {
      let pending: UnconfirmedOrganize | null = null;
      let failed = false;
      try {
        const list = await listUnconfirmedOrganize();
        pending = pickRecoverable(list.items);
      } catch {
        failed = true;
      }
      if (cancel) return;
      if (failed) {
        if (!keepRunning) apply(null);
      } else {
        const key = pending?.task_id
          ? `${pending.task_id}:${pending.status ?? 'succeeded'}`
          : 'empty';
        if (key !== seen) {
          seen = key;
          apply(pending);
        }
        keepRunning = pending?.status === 'running';
      }
      if (!cancel && keepRunning) timer = setTimeout(() => void tick(), POLL_MS);
    };
    void tick();
    return () => {
      cancel = true;
      if (timer) clearTimeout(timer);
    };
  }, [spaceId, categoryId, targetCategoryId]);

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
        <p className="p-6 text-sm text-fg-3" data-copy-key="common.loading" role="status">
          {t('common.loading')}
        </p>
      }
    >
      <OpenEntry />
    </Suspense>
  );
}
