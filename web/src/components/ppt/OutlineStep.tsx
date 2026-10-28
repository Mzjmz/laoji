'use client';

import { useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { ErrorText } from '@/components/ui/ErrorText';
import { Input } from '@/components/ui/Input';
import { codePointLength } from '@/lib/code-point-length';

/** 标题 ≤40 码点、要点 ≤80 码点。页序只靠上移下移，整表交给 onChange。超限不写入。 */
export const OUTLINE_TITLE_MAX = 40;
export const OUTLINE_POINT_MAX = 80;
const PAGES_MIN = 3;
const PAGES_MAX = 30;

export interface OutlinePage {
  title: string;
  points: string[];
}
export interface OutlineStepProps {
  outline: OutlinePage[];
  onChange: (outline: OutlinePage[]) => void;
  onNext: () => void;
  /** 传入才显示「重新生成」。进行中置灰并挡住连点。失败用 ppt.failed。不改已填大纲。 */
  onRegenerate?: () => Promise<void>;
}

const titleKey = (index: number) => `t:${index}`;
const pointKey = (page: number, point: number) => `p:${page}:${point}`;

export function OutlineStep({ outline, onChange, onNext, onRegenerate }: OutlineStepProps) {
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [regenerating, setRegenerating] = useState(false);
  const [regenerateFailed, setRegenerateFailed] = useState(false);
  const lock = useRef(false);

  const regenerate = () => {
    if (!onRegenerate || lock.current) return;
    lock.current = true;
    setRegenerating(true);
    setRegenerateFailed(false);
    let pending: Promise<void>;
    try {
      pending = Promise.resolve(onRegenerate());
    } catch {
      lock.current = false;
      setRegenerating(false);
      setRegenerateFailed(true);
      return;
    }
    void pending
      .then(
        () => {
          setRegenerateFailed(false);
        },
        () => {
          setRegenerateFailed(true);
        },
      )
      .finally(() => {
        lock.current = false;
        setRegenerating(false);
      });
  };
  const shown = (key: string, stored: string) => (key in drafts ? drafts[key] : stored);
  const over = (key: string, stored: string, max: number) =>
    codePointLength(shown(key, stored)) > max;
  const overLimit = outline.some(
    (page, index) =>
      over(titleKey(index), page.title, OUTLINE_TITLE_MAX) ||
      page.points.some((point, j) => over(pointKey(index, j), point, OUTLINE_POINT_MAX)),
  );
  const inRange = outline.length >= PAGES_MIN && outline.length <= PAGES_MAX;
  const canNext = inRange && !overLimit;

  const commit = (key: string, value: string, max: number, apply: () => void) => {
    if (codePointLength(value) > max) {
      setDrafts((current) => ({ ...current, [key]: value }));
      return;
    }
    setDrafts((current) => {
      if (!(key in current)) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });
    apply();
  };

  const move = (index: number, dir: -1 | 1) => {
    const target = index + dir;
    if (target < 0 || target >= outline.length) return;
    const next = outline.slice();
    const page = next.splice(index, 1)[0];
    if (!page) return;
    next.splice(target, 0, page);
    setDrafts({});
    onChange(next);
  };

  return (
    <section aria-label="大纲" className="flex flex-col gap-4">
      <ol aria-label="页级大纲" className="m-0 flex list-none flex-col gap-3 p-0">
        {outline.map((page, index) => {
          const n = index + 1;
          const titleId = `outline-title-err-${index}`;
          const titleOver = over(titleKey(index), page.title, OUTLINE_TITLE_MAX);
          return (
            <li
              key={index}
              aria-label={`第${n}页`}
              className="flex flex-col gap-2 rounded bg-card p-4"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm text-ink">第{n}页</span>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label={`上移第${n}页`}
                  disabled={index === 0}
                  onClick={() => move(index, -1)}
                >
                  上移
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label={`下移第${n}页`}
                  disabled={index === outline.length - 1}
                  onClick={() => move(index, 1)}
                >
                  下移
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label={`删除第${n}页`}
                  onClick={() => {
                    setDrafts({});
                    onChange(outline.filter((_, at) => at !== index));
                  }}
                >
                  删除
                </Button>
              </div>
              <label className="flex flex-col gap-1 text-xs text-fg-2">
                标题
                <Input
                  aria-label={`第${n}页标题`}
                  value={shown(titleKey(index), page.title)}
                  aria-invalid={titleOver}
                  aria-describedby={titleOver ? titleId : undefined}
                  onChange={(event) =>
                    commit(titleKey(index), event.target.value, OUTLINE_TITLE_MAX, () =>
                      onChange(
                        outline.map((item, at) =>
                          at === index ? { ...item, title: event.target.value } : item,
                        ),
                      ),
                    )
                  }
                />
              </label>
              {titleOver && <ErrorText id={titleId} copyKey="common.too_long" />}
              {page.points.map((point, j) => {
                const pointId = `outline-point-err-${index}-${j}`;
                const pointOver = over(pointKey(index, j), point, OUTLINE_POINT_MAX);
                return (
                  <label key={j} className="flex flex-col gap-1 text-xs text-fg-2">
                    要点
                    <Input
                      aria-label={`第${n}页要点${j + 1}`}
                      value={shown(pointKey(index, j), point)}
                      aria-invalid={pointOver}
                      aria-describedby={pointOver ? pointId : undefined}
                      onChange={(event) =>
                        commit(pointKey(index, j), event.target.value, OUTLINE_POINT_MAX, () =>
                          onChange(
                            outline.map((item, at) =>
                              at === index
                                ? {
                                    ...item,
                                    points: item.points.map((text, k) =>
                                      k === j ? event.target.value : text,
                                    ),
                                  }
                                : item,
                            ),
                          ),
                        )
                      }
                    />
                    {pointOver && <ErrorText id={pointId} copyKey="common.too_long" />}
                  </label>
                );
              })}
            </li>
          );
        })}
      </ol>
      <Button
        type="button"
        variant="secondary"
        onClick={() => onChange([...outline, { title: '', points: ['', ''] }])}
      >
        添加页
      </Button>
      <div className="flex flex-col gap-2" data-cell={inRange ? undefined : 'S21'}>
        {!inRange && <ErrorText copyKey="ppt.pages_range" />}
        {onRegenerate && regenerateFailed && <ErrorText copyKey="ppt.failed" />}
        <div className="flex flex-wrap gap-2">
          {onRegenerate && (
            <Button type="button" variant="secondary" disabled={regenerating} onClick={regenerate}>
              重新生成
            </Button>
          )}
          <Button
            type="button"
            data-testid="outline-next"
            disabled={!canNext}
            onClick={() => canNext && onNext()}
          >
            下一步：选模板
          </Button>
        </div>
      </div>
    </section>
  );
}
