import Link from 'next/link';

/**
 * A2 未在本基线，没有 lib/terms.ts 的 TERMS_VERSION。
 * 只链到草稿路由 /terms 与 /privacy。
 */
export function LegalPanel() {
  return (
    <section aria-labelledby="settings-legal-heading" className="flex flex-col gap-3">
      <h1 id="settings-legal-heading" className="text-base text-ink">
        协议与隐私
      </h1>
      <p className="text-sm text-fg-2">协议文本待法务提供（占位）</p>
      <ul className="flex flex-col gap-2">
        <li>
          <Link href="/terms" className="text-sm text-primary-deep">
            用户协议
          </Link>
        </li>
        <li>
          <Link href="/privacy" className="text-sm text-primary-deep">
            隐私政策
          </Link>
        </li>
      </ul>
    </section>
  );
}
