'use client';
/* eslint-disable @next/next/no-img-element -- thumbnail_url 由接口给出，不在 next/image 域名白名单 */
import { useId, useRef } from 'react';
import type { components } from '@/api/generated/schema';
import { Button } from '@/components/ui/Button';
import { XiaojiPose } from '@/components/ui/Xiaoji';
import { t } from '@/lib/i18n';
import { cn } from '@/lib/utils';

/** PRD F12 / openapi PptTemplate：糖果紫、水墨雅致、清爽蓝。 */
export type PptTemplateOption = components['schemas']['PptTemplate'];

/** 父级 GET /ppt/templates。缺省 ready。 */
export type TemplateLoadState = 'ready' | 'loading' | 'failed';

export type TemplateStepProps = {
  templates: readonly PptTemplateOption[];
  /** 未传、null 或空串时界面选中糖果紫，不因此调用 onSelect。 */
  value?: string | null;
  onSelect: (id: PptTemplateOption['id']) => void;
  /** loading 只默认选中糖果紫；failed 用 common.load_failed 并禁用下一步。 */
  loadState?: TemplateLoadState;
  onRetry?: () => void;
  onNext?: () => void;
};

/** AC-12-11：未选择时的默认模板。 */
export const PPT_TEMPLATE_DEFAULT_ID: PptTemplateOption['id'] = 'candy_purple';

const SWATCH: Record<PptTemplateOption['id'], string> = {
  candy_purple: 'bg-primary-soft',
  ink_wash: 'bg-muted',
  clear_blue: 'bg-blue-soft',
};

function resolveSelected(
  templates: readonly PptTemplateOption[],
  value: string | null | undefined,
): PptTemplateOption['id'] | null {
  const wanted = value == null || value === '' ? PPT_TEMPLATE_DEFAULT_ID : value;
  return templates.some((item) => item.id === wanted) ? (wanted as PptTemplateOption['id']) : null;
}

/**
 * P13 第 3 步：三套模板单选。数据与回调都走 props，不请求接口。
 * 键盘：一个 tab 停在当前项，方向键在 radiogroup 内移动选择。
 */
export function TemplateStep({
  templates,
  value,
  onSelect,
  loadState = 'ready',
  onRetry,
  onNext,
}: TemplateStepProps) {
  const groupName = useId();
  const inputRefs = useRef(new Map<string, HTMLInputElement>());
  const loading = loadState === 'loading';
  const failed = loadState === 'failed';
  // 加载中忽略已记住的水墨 / 清爽蓝，只允许糖果紫处于选中。
  const selected = loading
    ? templates.some((item) => item.id === PPT_TEMPLATE_DEFAULT_ID)
      ? PPT_TEMPLATE_DEFAULT_ID
      : null
    : resolveSelected(templates, value);
  const showTemplates = !failed && (!loading || templates.length > 0);
  const nextDisabled = failed || loading;

  const move = (delta: number) => {
    if (loading || failed) return;
    const count = templates.length;
    if (count === 0) return;
    const index = templates.findIndex((item) => item.id === selected);
    const start = index < 0 ? (delta > 0 ? -1 : 0) : index;
    const next = templates[(start + delta + count) % count];
    if (!next || next.id === selected) return;
    onSelect(next.id);
    inputRefs.current.get(next.id)?.focus();
  };

  return (
    <div className="flex w-full flex-col gap-3">
      {loading ? (
        <div
          data-cell="S29"
          data-testid="ppt-template-loading"
          aria-busy="true"
          className="flex flex-col items-center gap-2 py-2"
        >
          <XiaojiPose pose="think" size={64} />
          <p data-copy-key="common.loading" role="status" className="text-sm text-fg-2">
            {t('common.loading')}
          </p>
        </div>
      ) : null}
      {failed ? (
        <div
          role="alert"
          data-cell="S29"
          data-testid="ppt-templates-failed"
          className="flex items-center gap-2 py-4"
        >
          <span data-copy-key="common.load_failed" className="text-sm text-fg-2">
            {t('common.load_failed')}
          </span>
          <Button type="button" size="sm" variant="secondary" onClick={() => onRetry?.()}>
            重试
          </Button>
        </div>
      ) : null}
      {showTemplates ? (
        <div
          role="radiogroup"
          aria-label="模板"
          data-testid="ppt-template-step"
          className="grid w-full grid-cols-2 gap-4"
          onKeyDown={(event) => {
            if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
              event.preventDefault();
              move(1);
            } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
              event.preventDefault();
              move(-1);
            }
          }}
        >
          {templates.map((item) => {
            const checked = item.id === selected;
            return (
              <label
                key={item.id}
                className={cn(
                  'flex min-h-11 cursor-pointer flex-col gap-2 rounded-card border-2 p-4 text-sm text-ink shadow-card has-[:focus-visible]:shadow-ring-focus',
                  SWATCH[item.id],
                  checked ? 'border-primary' : 'border-transparent',
                )}
              >
                <input
                  ref={(node) => {
                    if (node) inputRefs.current.set(item.id, node);
                    else inputRefs.current.delete(item.id);
                  }}
                  type="radio"
                  name={groupName}
                  value={item.id}
                  checked={checked}
                  disabled={loading}
                  tabIndex={checked || (selected == null && item.id === templates[0]?.id) ? 0 : -1}
                  className="sr-only"
                  onChange={() => {
                    if (loading) return;
                    onSelect(item.id);
                  }}
                />
                <img
                  src={item.thumbnail_url}
                  alt=""
                  width={160}
                  height={96}
                  className="h-24 w-full rounded-card bg-card object-cover"
                />
                <span className="flex items-center justify-between gap-2">
                  <span>{item.name}</span>
                  {checked ? (
                    <span aria-hidden="true" className="text-primary">
                      ✓
                    </span>
                  ) : null}
                </span>
              </label>
            );
          })}
        </div>
      ) : null}
      {failed || onNext ? (
        <div className="flex justify-end">
          <Button
            type="button"
            data-testid="template-next"
            className="min-h-11"
            disabled={nextDisabled}
            onClick={() => {
              if (nextDisabled || !onNext) return;
              onNext();
            }}
          >
            下一步：生成
          </Button>
        </div>
      ) : null}
    </div>
  );
}
