'use client';
import Link from 'next/link';
import { Button } from '@/components/ui/Button';
import { Checkbox } from '@/components/ui/Checkbox';
import { XiaojiPose } from '@/components/ui/Xiaoji';
import { usePublicConfig } from '@/lib/api/hooks';
import { t } from '@/lib/i18n';
import { checklistEntryHref } from '@/lib/prep/links';
import type { PrepCard, PrepChecklistItem } from '@/lib/prep/types';
import { track } from '@/lib/track';
import { EVIDENCE, LEVEL } from './model';

type StrategyItem = NonNullable<NonNullable<NonNullable<PrepCard['plan']>['strategy']>[number]>;

function shown(value: string | undefined) {
  const text = value?.trim() ?? '';
  return text.length > 0 ? text : null;
}

/** 来源标签 + quote 全文。空 quote 只留标签。不截断（PRD 上限 120 字）、不跳转。 */
function evidenceText(type: keyof typeof EVIDENCE | undefined, quote: string | undefined) {
  const label = type ? EVIDENCE[type] : '';
  const text = quote?.trim() ?? '';
  return [label, text].filter((part) => part.length > 0).join(' ');
}

/** 缺字段不画空标题。开关关闭时接口不带回 strategy。 */
function StrategyCards({ items }: { items: StrategyItem[] | undefined }) {
  const cards = (items ?? [])
    .map((item) => ({
      title: shown(item.title),
      why: shown(item.why),
      action: shown(item.action),
      followUp: shown(item.follow_up),
    }))
    .filter((item) => item.title || item.why || item.action || item.followUp);
  if (cards.length === 0) return null;
  return (
    <section className="mt-4" data-testid="strategy">
      <h3 className="mb-2 text-sm text-ink">面试策略</h3>
      <div>
        {cards.map((item, index) => (
          <article key={`${item.title ?? 'card'}-${index}`}>
            {item.title && <p className="text-sm text-ink">{item.title}</p>}
            {item.why && (
              <p>
                <span>为何</span> {item.why}
              </p>
            )}
            {item.action && (
              <p>
                <span>行动</span> {item.action}
              </p>
            )}
            {item.followUp && (
              <p>
                <span>追问</span> {item.followUp}
              </p>
            )}
          </article>
        ))}
      </div>
    </section>
  );
}

export function MatchView({
  card,
  onUpload,
  onToggle,
}: {
  card: PrepCard;
  onUpload: (intent?: 'resume') => void;
  onToggle: (item: PrepChecklistItem, done: boolean) => Promise<void>;
}) {
  const cfg = usePublicConfig();
  const uploadOn = cfg.data?.resume_upload_enabled !== false;
  const basis = card.match?.basis ?? card.match_basis;
  const score = card.match?.score ?? card.match_score;
  const low = basis === 'resume' && (card.match?.confidence === 'low' || card.confidence === 'low');
  const high =
    basis === 'resume' &&
    !low &&
    typeof score === 'number' &&
    score >= 80 &&
    (card.match?.skills?.filter((s) => (s.evidence?.length ?? 0) > 0).length ?? 0) >= 3;
  const guide = card.analyze_status === 'ready' && basis === 'none';
  const noResume = basis === 'kb' || basis === 'self';
  const hasMatchReport =
    card.analyze_status !== 'failed' &&
    !guide &&
    (typeof score === 'number' ||
      (card.match?.strengths?.length ?? 0) > 0 ||
      (card.match?.improvements?.length ?? 0) > 0 ||
      (card.match?.skills?.length ?? 0) > 0);
  const checklist = card.plan?.checklist ?? [];
  const done = checklist.filter((item) => item.done).length;
  const recordHref = card.id
    ? `/knowledge/new?${new URLSearchParams({ job_card_id: card.id }).toString()}`
    : '/knowledge/new';
  return (
    <div data-testid="match-panel" className="rounded bg-card p-4 shadow-card">
      <h2 className="text-base text-ink">简历匹配度</h2>
      <p className="mt-1 text-xs text-fg-3">主要依据 JD + 简历 · 知识库条目补充引用</p>
      {guide && (
        <div data-cell="J2" className="mt-3">
          <p data-copy-key="prep.match_guide">{t('prep.match_guide')}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            {uploadOn && (
              <Button type="button" onClick={() => onUpload()}>
                上传简历
              </Button>
            )}
            <Button type="button" variant="secondary" onClick={() => onUpload()}>
              写自述
            </Button>
            <Link href={recordHref}>去记录</Link>
          </div>
        </div>
      )}
      {!guide && typeof score === 'number' && (
        <p
          data-testid="match-score"
          data-low={low ? 'true' : 'false'}
          className={
            low ? 'mt-3 font-num text-title text-fg-3' : 'mt-3 font-num text-title text-ink'
          }
        >
          {score}/100
        </p>
      )}
      {high && (
        <div data-cell="J7" className="mt-2 flex items-center gap-2">
          <XiaojiPose pose="happy" size={96} />
          <p data-copy-key="prep.match_high">{t('prep.match_high')}</p>
        </div>
      )}
      {low && (
        <p data-cell="J12" data-copy-key="prep.match_low_conf" className="text-sm text-fg-3">
          {t('prep.match_low_conf')}
        </p>
      )}
      {noResume && (
        <div data-cell="J1" className="mt-2">
          <p data-copy-key="prep.match_no_resume">{t('prep.match_no_resume')}</p>
          {uploadOn && (
            <Button
              type="button"
              data-testid="upload-resume"
              className="mt-2"
              onClick={() => onUpload('resume')}
            >
              {t('prep.upload_resume_cta')}
            </Button>
          )}
        </div>
      )}
      {card.match?.strengths && card.match.strengths.length > 0 && (
        <section className="mt-4">
          <h3 className="text-sm text-ink">匹配优势</h3>
          <ul>
            {card.match.strengths.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ul>
        </section>
      )}
      {card.match?.improvements && card.match.improvements.length > 0 && (
        <section className="mt-2">
          <h3 className="text-sm text-ink">提升空间</h3>
          <ul>
            {card.match.improvements.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ul>
        </section>
      )}
      <ul className="mt-3 flex flex-col gap-2" data-testid="skills">
        {card.match?.skills?.map((s) => (
          <li key={s.name} className="text-sm">
            <span className="text-ink">{s.name}</span>
            <span className="ml-2 text-xs text-fg-3">{s.level ? LEVEL[s.level] : ''}</span>
            {(s.evidence?.length ?? 0) === 0 && s.level === 'gap' && (
              <span data-copy-key="prep.no_evidence" className="ml-2 text-xs">
                {t('prep.no_evidence')}
              </span>
            )}
            {s.evidence?.map((ev, i) => (
              <span
                key={i}
                data-testid="evidence"
                className="ml-2 break-words rounded-pill bg-muted px-2 text-xs text-fg-2"
              >
                {evidenceText(ev.type, ev.quote)}
              </span>
            ))}
          </li>
        ))}
      </ul>
      {checklist.length > 0 && (
        <section className="mt-4">
          <h3 className="mb-2 text-sm text-ink">
            备战清单 {done}/{checklist.length}
          </h3>
          <ul data-testid="checklist" className="flex flex-col gap-2">
            {checklist.map((item) => (
              <li key={item.id} className="flex items-center justify-between gap-2">
                <Checkbox
                  checked={!!item.done}
                  data-testid={`check-${item.id}`}
                  label={item.text}
                  className="focus-within:outline focus-within:outline-2 focus-within:outline-primary focus-within:-outline-offset-2"
                  onChange={(e) => void onToggle(item, e.target.checked)}
                />
                <Link
                  href={checklistEntryHref(card.id ?? '', item)}
                  data-testid={`to-note-${item.id}`}
                  onClick={() =>
                    track('checklist_to_entry', {
                      job_card_id: card.id ?? '',
                      checklist_item_id: item.id,
                    })
                  }
                >
                  去补笔记
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
      <StrategyCards items={card.plan?.strategy} />
      {hasMatchReport && (
        <p data-copy-key="ai.disclaimer" className="mt-3 text-xs text-fg-3">
          {t('ai.disclaimer')}
        </p>
      )}
    </div>
  );
}
