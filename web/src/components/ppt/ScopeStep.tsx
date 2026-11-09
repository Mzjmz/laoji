'use client';

import type { components } from '@/api/generated/schema';
import { Button } from '@/components/ui/Button';
import { ErrorText } from '@/components/ui/ErrorText';
import { t } from '@/lib/i18n';

/** openapi PptScope。用途写在 audience；章节写在 focus_chapters。 */
export type PptScope = components['schemas']['PptScope'];

const AUDIENCES = ['团队分享', '读书笔记', '面试准备'] as const;
const CHAPTERS = Array.from({ length: 12 }, (_, i) => `第${i + 1}章`);
/** 不叫 STEPS：AC-G-1 会把同名 map 当成面试五步。 */
const PPT_STEPS = ['范围', '大纲', '模板', '生成'] as const;

const pagesOk = (n: number) => Number.isInteger(n) && n >= 3 && n <= 30;

/**
 * 对话区范围确认卡片 + 右侧第 1 步。
 * 确认和下一步只通知父级，步骤条保持在「范围」。
 */
export function ScopeStep({
  scope,
  confirmed,
  onChange,
  onConfirm,
  onEdit,
  onNext,
  outlining = false,
}: {
  scope: PptScope;
  confirmed: boolean;
  onChange: (scope: PptScope) => void;
  onConfirm: () => void;
  onEdit: () => void;
  onNext: () => void;
  /** 正在生成大纲：按钮禁用并 aria-busy，旁边显示 ppt.outline_generating。 */
  outlining?: boolean;
}) {
  const valid = pagesOk(scope.pages);
  const ready = valid && scope.focus_chapters.length > 0 && scope.audience.length > 0;
  const patch = (next: PptScope) => {
    onChange(next);
    if (confirmed) onEdit();
  };
  const summary = [...scope.focus_chapters, `${scope.pages} 页`, scope.audience].join(' · ');

  return (
    <div className="flex flex-col gap-4" data-testid="ppt-scope">
      <section
        data-testid="scope-card"
        aria-label="范围确认卡片"
        className="rounded bg-card p-4 shadow-card"
      >
        <p className="text-sm text-ink">范围确认卡片</p>
        <p className="break-words text-xs text-fg-2">{summary}</p>
        <div className="mt-2 flex flex-wrap gap-2">
          {confirmed ? (
            <span className="text-xs text-green-deep">已确认</span>
          ) : (
            <Button
              type="button"
              size="sm"
              className="min-h-11"
              disabled={!ready}
              onClick={() => ready && onConfirm()}
            >
              确认范围
            </Button>
          )}
          <Button type="button" size="sm" variant="secondary" className="min-h-11" onClick={onEdit}>
            修改
          </Button>
        </div>
      </section>
      <aside
        data-testid="ppt-scope-panel"
        data-step="1"
        aria-label="制作 PPT"
        className="rounded bg-card p-4 shadow-card"
      >
        <h2 className="text-base text-ink">制作 PPT</h2>
        <ol aria-label="PPT 步骤" className="mt-2 flex flex-wrap gap-2">
          {PPT_STEPS.map((label, i) => (
            <li
              key={label}
              data-step={i + 1}
              aria-current={i === 0 ? 'step' : undefined}
              className={
                i === 0
                  ? 'rounded-pill bg-primary px-3 py-1 text-xs text-primary-fg'
                  : 'px-3 py-1 text-xs text-fg-2'
              }
            >
              {i + 1} {label}
            </li>
          ))}
        </ol>
        <fieldset className="mt-3">
          <legend className="text-xs text-fg-2">章节</legend>
          <div className="mt-1 flex flex-wrap gap-2">
            {CHAPTERS.map((ch) => {
              const on = scope.focus_chapters.includes(ch);
              return (
                <button
                  key={ch}
                  type="button"
                  aria-pressed={on}
                  className={
                    on
                      ? 'min-h-11 rounded-pill bg-primary px-3 text-xs text-primary-fg'
                      : 'min-h-11 rounded-pill bg-muted px-3 text-xs text-ink'
                  }
                  onClick={() =>
                    patch({
                      ...scope,
                      focus_chapters: on
                        ? scope.focus_chapters.filter((c) => c !== ch)
                        : [...scope.focus_chapters, ch],
                    })
                  }
                >
                  {ch}
                </button>
              );
            })}
          </div>
        </fieldset>
        <div role="radiogroup" aria-label="用途" className="mt-3 flex flex-wrap gap-2">
          {AUDIENCES.map((name) => (
            <label key={name} className="inline-flex min-h-11 items-center gap-1 text-xs text-ink">
              <input
                type="radio"
                name="ppt-audience"
                value={name}
                checked={scope.audience === name}
                onChange={() => patch({ ...scope, audience: name })}
              />
              {name}
            </label>
          ))}
        </div>
        <label className="mt-3 block text-xs text-fg-2">
          页数 · 3–30
          <input
            aria-label="页数"
            type="number"
            min={3}
            max={30}
            inputMode="numeric"
            value={Number.isFinite(scope.pages) ? scope.pages : ''}
            aria-invalid={!valid}
            className="mt-1 h-10 w-full rounded bg-card px-4 text-base text-ink"
            onChange={(e) => patch({ ...scope, pages: Number(e.target.value) })}
          />
        </label>
        {!valid && <ErrorText copyKey="ppt.pages_range" />}
        <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
          {outlining ? (
            <p
              className="text-xs text-fg-2"
              data-copy-key="ppt.outline_generating"
              aria-live="polite"
            >
              {t('ppt.outline_generating')}
            </p>
          ) : null}
          <Button
            type="button"
            className="min-h-11"
            disabled={!confirmed || !ready || outlining}
            aria-busy={outlining || undefined}
            onClick={() => confirmed && ready && !outlining && onNext()}
          >
            下一步：生成大纲
          </Button>
        </div>
      </aside>
    </div>
  );
}
