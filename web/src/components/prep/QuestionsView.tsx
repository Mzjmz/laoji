'use client';
import { useQueryClient } from '@tanstack/react-query';
import { qk } from '@/lib/api/hooks';
import { patchQuestion, type QuestionStatus } from '@/lib/api/prep';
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
      track('question_mark', { status });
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
    </div>
  );
}

function QuestionRow({
  item,
  onMark,
}: {
  item: Item;
  onMark: (questionId: string, status: QuestionStatus) => Promise<void>;
}) {
  const status = item.status ?? 'unpracticed';
  const entryIds = item.basis === 'entry' ? (item.entry_ids ?? []) : [];
  return (
    <li data-testid={item.id ? `question-${item.id}` : undefined} className="text-sm text-ink">
      <p>{item.stem}</p>
      {(item.points?.length ?? 0) > 0 && (
        <ul className="mt-1 list-disc pl-5 text-xs text-fg-2">
          {item.points?.map((point, index) => (
            <li key={`${point}-${index}`}>{point}</li>
          ))}
        </ul>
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
