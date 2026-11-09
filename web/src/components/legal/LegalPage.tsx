import type { ReactNode } from 'react';
import type { LegalDoc, LegalText } from '@/content/legal/types';
import { t } from '@/lib/i18n';
import { TERMS_VERSION } from '@/lib/terms';

/** 未审定稿标记。直接可见，字号 text-base。 */
export const LEGAL_DRAFT_LABEL = '草案，待法务审定';

function inline(text: string): ReactNode {
  return text
    .split(/(\*\*[^*]+\*\*)/g)
    .filter((part) => part !== '')
    .map((part, i) =>
      part.startsWith('**') ? <strong key={i}>{part.slice(2, -2)}</strong> : part,
    );
}

function Paragraph({ text }: { text: LegalText }) {
  if (typeof text !== 'string') {
    return (
      <p className="mb-2 break-words" data-copy-key={text.key}>
        {t(text.key)}
      </p>
    );
  }
  return <p className="mb-2 break-words">{inline(text)}</p>;
}

/** 静态法律页。窄屏折行，信息块纵向堆叠。 */
export function LegalPage({ doc }: { doc: LegalDoc }) {
  return (
    <article className="mx-auto w-full min-w-0 max-w-3xl break-words px-4 py-6 text-sm text-ink">
      <p className="mb-4 rounded bg-orange-soft px-4 py-3 text-base font-bold text-orange-deep">
        {LEGAL_DRAFT_LABEL}
      </p>
      <p className="mb-4 text-sm text-ink">
        协议版本 <span>{TERMS_VERSION}</span>
      </p>
      <h1 className="mb-2 text-title text-ink">{doc.title}</h1>
      <p className="mb-2 text-fg-2">{doc.lead}</p>
      <p className="mb-6 text-fg-2">{inline(doc.meta)}</p>
      {doc.sections.map((section) => (
        <section key={section.heading} className="mb-6 min-w-0">
          <h2 className="mb-2 text-base text-ink">{section.heading}</h2>
          {section.table && (
            <div className="mb-3 grid min-w-0 gap-2">
              {section.table.rows.map((row) => (
                <div key={row[0]} className="min-w-0 rounded bg-card p-3 shadow-card">
                  {section.table?.headers.map((header, i) => (
                    <p key={header} className="break-words">
                      <span className="text-fg-3">{header}：</span>
                      {inline(row[i] ?? '')}
                    </p>
                  ))}
                </div>
              ))}
            </div>
          )}
          {section.paragraphs?.map((paragraph, i) => (
            <Paragraph key={`${section.heading}-${i}`} text={paragraph} />
          ))}
        </section>
      ))}
    </article>
  );
}
