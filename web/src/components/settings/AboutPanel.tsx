import { t } from '@/lib/i18n';
import { SUPPORT_EMAIL } from '@/lib/support';
import { APP_VERSION } from '@/lib/track';

export function AboutPanel({ embeddingMock = false }: { embeddingMock?: boolean }) {
  return (
    <section aria-labelledby="settings-about-heading" className="flex flex-col gap-3">
      <h1 id="settings-about-heading" className="text-base text-ink">
        关于老己
      </h1>
      <p className="text-base text-ink">老己</p>
      <p className="text-sm text-fg-2">遇见自己，爱你老己</p>
      <p className="text-sm text-fg-2">一期封闭测试</p>
      <p className="text-sm text-ink">版本 {APP_VERSION}</p>
      <p className="text-sm text-fg-2">
        客服{' '}
        <a className="text-primary-deep" href={`mailto:${SUPPORT_EMAIL}`}>
          {SUPPORT_EMAIL}
        </a>
      </p>
      <p className="text-sm text-fg-2">AI 回答和面试点评仅供参考，请对照引用来源</p>
      {embeddingMock ? (
        <p
          className="text-sm text-fg-2"
          data-testid="about-embedding-mock"
          data-copy-key="about.embedding_mock"
        >
          {t('about.embedding_mock')}
          <span className="ml-2 text-xs text-fg-3" data-testid="about-embedding-provider">
            EMBEDDING_PROVIDER=mock
          </span>
        </p>
      ) : null}
    </section>
  );
}
