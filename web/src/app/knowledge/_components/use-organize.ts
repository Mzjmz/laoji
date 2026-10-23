'use client';
/** 发起整理（同步，经 runOrganize），成功后回写 organize_daily 剩余并在首次达 80% 时提示一次 quota.warn80。 */
import { useState } from 'react';
import { useQuota } from '@/lib/api/hooks';
import { useToast } from '@/components/ui/Toast';
import { t } from '@/lib/i18n';
import type { OrganizeBody, OrganizeResult } from '@/lib/knowledge/api';
import { runOrganize } from '@/lib/knowledge/organize';
import { ORGANIZE_LABEL, organizeErrorKey } from '@/lib/knowledge/organize-errors';

export function useOrganize() {
  const quota = useQuota();
  const toast = useToast();
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<ReturnType<typeof organizeErrorKey> | null>(null);
  const item = quota.item('organize_daily');
  const exhausted = item?.remaining === 0;

  const run = async (body: OrganizeBody): Promise<OrganizeResult | null> => {
    setRunning(true);
    setError(null);
    try {
      const r = await runOrganize(body);
      if (
        typeof r.quota_remaining === 'number' &&
        quota.applyRemaining('organize_daily', r.quota_remaining, r.warn80)
      )
        toast(t('quota.warn80', { 功能: ORGANIZE_LABEL, n: r.quota_remaining }), 'quota.warn80');
      return r;
    } catch (e) {
      setError(organizeErrorKey(e));
      void quota.refresh();
      return null;
    } finally {
      setRunning(false);
    }
  };
  return { run, running, error, exhausted, item };
}
