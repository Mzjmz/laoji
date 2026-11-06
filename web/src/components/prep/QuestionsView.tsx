'use client';
import { useId, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/Button';
import { QuotaBlockedClick } from '@/components/ui/QuotaBlockedClick';
import { qk, QUOTA_LABEL, useQuota } from '@/lib/api/hooks';
import { generateQuestions, patchQuestion, type QuestionStatus } from '@/lib/api/prep';
import { t } from '@/lib/i18n';
import {
  groupQuestions,
  isPracticeStatus,
  PRACTICE_LABEL,
  PRACTICE_STATUSES,
} from '@/lib/prep/questions';
import type { PrepCard } from '@/lib/prep/types';
import { track } from '@/lib/track';

type Item = NonNullable<PrepCard['questions']>[number];

/** prep-03 押题。六类各一组，组上是题数；entry 命中保留 entry_ids；练习状态走 PATCH。 */
export function QuestionsView({ card }: { card: PrepCard }) {
  const qc = useQueryClient();
  const groups = groupQuestions(card.questions);
  async function mark(questionId: string, status: QuestionStatus) {
    if (!card.id) return;
    const key = qk.jobCard(card.id);
    const prev = qc.getQueryData<PrepCard>(key);
    qc.setQueryData<PrepCard>(key, (old) =>
      old
        ? {
            ...old,
            questions: old.questions?.map((item) =>
              item.id === questionId ? { ...item, status } : item,
            ),
          }
        : old,
    );
    try {
      await patchQuestion(card.id, questionId, status);
      const category = card.questions?.find((item) => item.id === questionId)?.category;
      // 附录 D 要 category 和 status。缺的一侧省略，不补默认值，题干不进 props。
      track('question_mark', category ? { category, status } : { status });
    } catch {
      if (prev) qc.setQueryData(key, prev);
      return;
    }
    await qc.invalidateQueries({ queryKey: key });
  }
  return (
    <div data-testid="questions-panel" className="flex flex-col gap-4">
      {card.generic_questions && (
        <p data-copy-key="prep.q_generic" className="text-sm text-pink-deep">
          {t('prep.q_generic')}
        </p>
      )}
      {groups.map((group) => (
        <section
          key={group.category}
          data-testid={`question-group-${group.category}`}
          data-count={group.count}
          className="rounded bg-card p-4 shadow-card"
        >
          <h2 className="flex items-center justify-between text-sm text-ink">
            <span>{group.label}</span>
            <span data-testid={`question-count-${group.category}`} className="font-num text-fg-2">
              {group.count}
            </span>
          </h2>
          {group.items.length > 0 && (
            <ul className="mt-3 flex flex-col gap-3">
              {group.items.map((item, index) => (
                <QuestionRow
                  key={item.id ?? `${group.category}-${index}`}
                  item={item}
                  onMark={mark}
                />
              ))}
            </ul>
          )}
        </section>
      ))}
      <Regenerate card={card} />
    </div>
  );
}

/** questions_daily 用尽时再生成置灰（S36）。仍有次数才 POST。 */
function Regenerate({ card }: { card: PrepCard }) {
  const quota = useQuota();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const left = quota.item('questions_daily');
  const exhausted = !!left && (left.remaining ?? 0) <= 0;
  const again = (card.questions?.length ?? 0) > 0 || card.questions_status === 'ready';
  return (
    <div className="flex flex-col items-start gap-2">
      {exhausted && (
        <p data-copy-key="quota.exhausted" className="text-sm text-pink-deep">
          {t('quota.exhausted', { 功能: QUOTA_LABEL.questions_daily })}
        </p>
      )}
      <QuotaBlockedClick blocked={exhausted} quotaKey="questions_daily">
        <Button
          type="button"
          data-testid="questions-generate"
          data-cell={exhausted ? 'S36' : undefined}
          className={exhausted ? 'pointer-events-none' : undefined}
          disabled={exhausted || busy || card.questions_status === 'generating'}
          onClick={() => {
            if (exhausted || busy || !card.id) return;
            setBusy(true);
            void generateQuestions(card.id)
              .then(() => qc.invalidateQueries({ queryKey: qk.jobCard(card.id!) }))
              .finally(() => setBusy(false));
          }}
        >
          {again ? '重新生成' : '生成'}
        </Button>
      </QuotaBlockedClick>
    </div>
  );
}

/** 内描边。展开钮在列表里，向外的环容易被卡片裁掉。 */
const focusRing =
  'focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary focus-visible:-outline-offset-2';

function QuestionRow({
  item,
  onMark,
}: {
  item: Item;
  onMark: (questionId: string, status: QuestionStatus) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const status = item.status ?? 'unpracticed';
  const points = item.points ?? [];
  const entryIds = item.basis === 'entry' ? (item.entry_ids ?? []) : [];
  return (
    <li data-testid={item.id ? `question-${item.id}` : undefined} className="text-sm text-ink">
      <p>{item.stem}</p>
      {item.skill ? <p className="text-xs text-fg-2">{item.skill}</p> : null}
      {item.id && (
        <button
          type="button"
          data-testid={`expand-${item.id}`}
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          className={`mt-1 text-xs text-primary-deep ${focusRing}`}
          onClick={() => {
            setOpen((prev) => {
              const next = !prev;
              if (!next) return next;
              const props: Record<string, string> = {};
              if (item.category) props.category = item.category;
              if (item.status) props.status = item.status;
              if (props.category || props.status) track('question_expand', props);
              return next;
            });
          }}
        >
          {open ? '收起' : '展开'}
        </button>
      )}
      {open && (
        <div id={panelId} data-testid={item.id ? `focus-${item.id}` : undefined} className="mt-1">
          {item.skill ? (
            <div data-testid={item.id ? `skill-focus-${item.id}` : undefined}>
              <p className="text-xs text-fg-3">考察点</p>
              <p className="text-xs text-fg-2">{item.skill}</p>
            </div>
          ) : null}
          {points.length > 0 && (
            <div data-testid={item.id ? `points-focus-${item.id}` : undefined}>
              <p className="text-xs text-fg-3">回答要点</p>
              <ul className="list-disc pl-5 text-xs text-fg-2">
                {points.map((point, index) => (
                  <li key={`${point}-${index}`}>{point}</li>
                ))}
              </ul>
            </div>
          )}
          {entryIds.length > 0 && (
            <ul data-testid={`entry-ids-${item.id}`} className="mt-1 text-xs text-fg-3">
              {entryIds.map((id) => (
                <li key={id} data-entry-id={id}>
                  条目 {id}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {item.id && (
        <label className="mt-2 flex items-center gap-2 text-xs text-fg-2">
          练习状态
          <select
            data-testid={`practice-${item.id}`}
            className="rounded bg-card text-sm text-ink"
            value={status}
            onChange={(event) => {
              const next = event.target.value;
              if (isPracticeStatus(next)) void onMark(item.id!, next);
            }}
          >
            {PRACTICE_STATUSES.map((value) => (
              <option key={value} value={value}>
                {PRACTICE_LABEL[value]}
              </option>
            ))}
          </select>
        </label>
      )}
    </li>
  );
}
