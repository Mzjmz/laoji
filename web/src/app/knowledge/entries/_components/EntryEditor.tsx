'use client';
/** P05 编辑（P05-entry-edit-leave）：S10 离开未保存、S41 版本冲突、草稿恢复、AC-05-1 标题必填。 */
import { useRef, useState } from 'react';
import { EntryBody } from '@/components/knowledge/EntryBody';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { ErrorText } from '@/components/ui/ErrorText';
import { EmptyState } from '@/components/ui/EmptyState';
import { Input, Textarea } from '@/components/ui/Input';
import { Skeleton } from '@/components/ui/Skeleton';
import { ENTRY_TITLE_MAX, KEY_POINT_MAX, codePointLength } from '@/lib/code-point-length';
import { t } from '@/lib/i18n';
import { ApiError } from '@/lib/errors';
import type { Difficulty } from '@/lib/knowledge/api';
import { DIFFICULTY_LABEL, hhmm } from '@/lib/knowledge/labels';
import { narrowPage, touchTarget } from '@/lib/responsive';
import { cn } from '@/lib/utils';
import { entryPath, useEntryEditor } from './use-entry-editor';

const DIFFS: Difficulty[] = ['junior', 'mid', 'senior'];

export function EntryEditor({ entryId }: { entryId: string }) {
  const ed = useEntryEditor(entryId);
  const leaveSafeRef = useRef<HTMLButtonElement>(null);
  const [preview, setPreview] = useState(false);
  const f = ed.fields;

  if (ed.entry.isError && ed.entry.error instanceof ApiError && ed.entry.error.status === 404)
    return <EmptyState title={t('common.not_found')} />;
  if (!f) return <Skeleton className="h-64" />;

  const titleTooLong = codePointLength((f.title ?? '').trim()) > ENTRY_TITLE_MAX;
  const pointTooLong = (f.key_points ?? []).some((line) => codePointLength(line) > KEY_POINT_MAX);

  return (
    <section data-page="P05-edit" className={`flex flex-col gap-4 ${narrowPage}`}>
      {ed.conflict && (
        <div
          data-cell="S41"
          className="flex flex-wrap items-center gap-2"
          data-testid="version-conflict"
        >
          <ErrorText copyKey="entry.version_conflict" />
          <Button type="button" size="sm" variant="secondary" onClick={() => void ed.refresh()}>
            刷新
          </Button>
        </div>
      )}
      {ed.restore && (
        <div
          role="status"
          data-testid="draft-restore"
          className="flex flex-wrap items-center gap-2 rounded bg-muted px-4 py-2 text-xs text-fg-2"
        >
          <span className="min-w-0 break-words">
            有 {hhmm(ed.restore.savedAt)} 自动保存的草稿，和当前内容不同
          </span>
          <Button type="button" size="sm" onClick={ed.restoreDraft}>
            恢复草稿
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={ed.discardDraft}>
            丢弃
          </Button>
        </div>
      )}
      <header className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-fg-3" data-testid="autosave">
          {ed.savedAt ? `✓ 草稿已自动保存 ${hhmm(ed.savedAt)}` : ''}
        </span>
        <div className="flex gap-2">
          <Button
            type="button"
            variant="secondary"
            data-testid="cancel"
            onClick={() => ed.requestLeave(entryPath(entryId))}
          >
            取消
          </Button>
          <Button
            type="button"
            data-testid="save"
            disabled={!ed.titleOk || ed.saving || titleTooLong || pointTooLong}
            onClick={() => {
              if (titleTooLong || pointTooLong) return;
              void ed.save();
            }}
          >
            {ed.saving ? '保存中…' : '保存'}
          </Button>
        </div>
      </header>
      {ed.error && <ErrorText error={ed.error} />}
      <label className="flex flex-col gap-1 text-xs text-fg-2">
        标题
        <Input
          data-testid="title"
          maxLength={ENTRY_TITLE_MAX}
          value={f.title ?? ''}
          aria-invalid={!ed.titleOk || titleTooLong}
          aria-describedby={!ed.titleOk ? 'entry-title-error' : undefined}
          onChange={(e) => ed.update({ title: e.target.value })}
        />
        {titleTooLong && <ErrorText copyKey="entry.too_long" />}
        {!ed.titleOk && (
          <span
            id="entry-title-error"
            role="alert"
            data-testid="title-required"
            className="text-xs text-pink-deep"
          >
            标题必填
          </span>
        )}
      </label>
      <label className="flex flex-col gap-1 text-xs text-fg-2">
        问题
        <Textarea
          data-testid="question"
          maxCount={500}
          value={f.question ?? ''}
          onChange={(e) => ed.update({ question: e.target.value })}
        />
      </label>
      <label className="flex flex-col gap-1 text-xs text-fg-2">
        要点（每行一条）
        <Textarea
          data-testid="key-points"
          maxLength={KEY_POINT_MAX}
          aria-invalid={pointTooLong}
          value={(f.key_points ?? []).join('\n')}
          onChange={(e) => ed.update({ key_points: e.target.value.split('\n').slice(0, 10) })}
        />
        {pointTooLong && <ErrorText copyKey="entry.too_long" />}
      </label>
      <div className="flex flex-col gap-1 text-xs text-fg-2">
        <div className="flex items-center gap-2">
          <span id="entry-content-label">详解</span>
          <button
            type="button"
            className={cn(
              'inline-flex min-h-11 items-center text-xs',
              !preview && 'text-primary-deep',
            )}
            onClick={() => setPreview(false)}
          >
            编辑 Markdown
          </button>
          <button
            type="button"
            className={cn(
              'inline-flex min-h-11 items-center text-xs',
              preview && 'text-primary-deep',
            )}
            onClick={() => setPreview(true)}
          >
            预览
          </button>
        </div>
        {preview ? (
          <EntryBody source={f.content_md} testId="preview" className="rounded bg-card p-4" />
        ) : (
          <Textarea
            data-testid="content"
            aria-labelledby="entry-content-label"
            maxCount={20000}
            value={f.content_md ?? ''}
            onChange={(e) => ed.update({ content_md: e.target.value })}
          />
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs text-fg-2">
        难度
        {DIFFS.map((d) => (
          <Button
            key={d}
            type="button"
            size="sm"
            className={touchTarget}
            variant={f.difficulty === d ? 'primary' : 'secondary'}
            aria-pressed={f.difficulty === d}
            onClick={() => ed.update({ difficulty: f.difficulty === d ? null : d })}
          >
            {DIFFICULTY_LABEL[d]}
          </Button>
        ))}
      </div>
      <label className="flex flex-col gap-1 text-xs text-fg-2">
        标签（逗号分隔，最多 10 个）
        <Input
          data-testid="tags"
          value={(f.tags ?? []).join(',')}
          onChange={(e) =>
            ed.update({
              tags: e.target.value
                .split(/[,，]/)
                .map((s) => s.trim().slice(0, 10))
                .filter(Boolean)
                .slice(0, 10),
            })
          }
        />
      </label>
      <Dialog
        open={!!ed.leaveTo}
        onClose={ed.cancelLeave}
        title="还有未保存的修改"
        initialFocusRef={leaveSafeRef}
        footer={
          <div className="flex w-full min-w-0 flex-wrap justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              data-testid="leave-confirm"
              onClick={ed.confirmLeave}
            >
              离开
            </Button>
            <Button
              ref={leaveSafeRef}
              type="button"
              data-testid="leave-cancel"
              onClick={ed.cancelLeave}
            >
              继续编辑
            </Button>
          </div>
        }
      >
        <p data-cell="S10" className="text-sm text-fg-2">
          {t('entry.leave_unsaved')}
        </p>
      </Dialog>
      <Dialog
        open={!!ed.staleConfirm}
        onClose={ed.cancelStale}
        title="恢复草稿"
        footer={
          <div className="flex w-full min-w-0 flex-wrap justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              data-testid="stale-cancel"
              onClick={ed.cancelStale}
            >
              取消
            </Button>
            <Button type="button" data-testid="stale-confirm" onClick={ed.confirmStale}>
              继续
            </Button>
          </div>
        }
      >
        {/* TODO(FE-A): 文案进附录 F 后改用 key */}
        <p data-testid="stale-text" className="text-sm text-fg-2">
          服务端已有更新（版本 {ed.staleConfirm?.serverVersion}），继续将覆盖
        </p>
      </Dialog>
    </section>
  );
}
