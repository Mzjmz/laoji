import Link from 'next/link';

/**
 * 草稿正文在 /terms 与 /privacy，版本号只写 TERMS_VERSION。
 * 定稿前这里仍标明待法务提供。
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
