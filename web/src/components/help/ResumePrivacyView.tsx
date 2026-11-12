'use client';

import { Button } from '@/components/ui/Button';
import { parseResumePrivacyMarkdown, RESUME_PRIVACY_MARKDOWN } from '@/content/help/resume-privacy';
import { t } from '@/lib/i18n';

export type HelpStatus = 'ready' | 'loading' | 'error';

/**
 * 静态帮助正文。加载中 / 加载失败走已有 common.loading、common.load_failed。
 * 附录 F 没有「返回」key，页面不另写返回文案。
 */
export function ResumePrivacyView({
  status = 'ready',
  onRetry,
  titleId = 'help-title',
}: {
  status?: HelpStatus;
  onRetry?: () => void;
  /** 页面传入，让 /help 与 /help/resume-privacy 的标题 id 分开。 */
  titleId?: string;
}) {
  if (status === 'loading' || status === 'error') {
    const key = status === 'loading' ? 'common.loading' : 'common.load_failed';
    return (
      <main className="mx-auto w-full min-w-0 max-w-2xl px-4 py-8">
        {status === 'error' ? (
          <Button type="button" variant="secondary" data-copy-key={key} onClick={onRetry}>
            {t(key)}
          </Button>
        ) : (
          <p data-copy-key={key} role="status" className="text-sm text-fg-2">
            {t(key)}
          </p>
        )}
      </main>
    );
  }

  const doc = parseResumePrivacyMarkdown(RESUME_PRIVACY_MARKDOWN);
  return (
    <main aria-labelledby={titleId} className="mx-auto w-full min-w-0 max-w-2xl px-4 py-8">
      <article aria-labelledby={titleId}>
        <h1 id={titleId} className="text-title text-ink">
          {doc.title}
        </h1>
        <div className="mt-6 flex flex-col gap-4">
          {doc.qa.map((item) => (
            <section key={item.question} className="min-w-0 rounded bg-card p-4 shadow-card">
              <h2 className="text-base text-ink">{item.question}</h2>
              <p className="mt-2 break-words text-sm text-fg-2">{item.answer}</p>
            </section>
          ))}
        </div>
        <p className="mt-6 break-words text-sm text-fg-3">{doc.more}</p>
      </article>
    </main>
  );
}
