'use client';
import { useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { PrepApp } from '@/components/prep/PrepApp';
import { usePublicConfig } from '@/lib/api/hooks';
import { t } from '@/lib/i18n';

/**
 * prep-03。feature_questions_enabled 不是 true 时回到岗位解析。
 * 打开后留在本页，按六类展示题数、条目命中和练习状态。
 */
export default function PrepQuestionsPage() {
  const cfg = usePublicConfig();
  const { replace } = useRouter();
  const sent = useRef(false);
  const open = cfg.isFetched && cfg.data?.feature_questions_enabled === true;
  useEffect(() => {
    if (sent.current || !cfg.isFetched || cfg.data?.feature_questions_enabled === true) return;
    sent.current = true;
    replace('/prep');
  }, [cfg.isFetched, cfg.data?.feature_questions_enabled, replace]);
  if (!open) {
    return (
      <p
        role="status"
        data-testid="questions-loading"
        data-copy-key="common.loading"
        className="text-sm text-fg-2"
      >
        {t('common.loading')}
      </p>
    );
  }
  return <PrepApp view="questions" />;
}
