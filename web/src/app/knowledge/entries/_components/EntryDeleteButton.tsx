'use client';
/** P05 右栏删除：二次确认只显示条目标题与「删除」「取消」。成功后刷新条目列表并回到 /knowledge。 */
import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { EmptyState } from '@/components/ui/EmptyState';
import { useToast } from '@/components/ui/Toast';
import { ApiError, resolveError } from '@/lib/errors';
import { t } from '@/lib/i18n';
import { deleteEntry } from '@/lib/knowledge/api';
import { touchTarget } from '@/lib/responsive';

export function EntryDeleteButton({ entryId, title }: { entryId: string; title: string }) {
  const router = useRouter();
  const qc = useQueryClient();
  const toast = useToast();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [missing, setMissing] = useState(false);

  const close = () => {
    if (busy) return;
    setOpen(false);
  };

  const confirm = async () => {
    setBusy(true);
    try {
      await deleteEntry(entryId);
      setOpen(false);
      await qc.invalidateQueries({ queryKey: ['entries'] });
      router.push('/knowledge');
    } catch (e) {
      const resolved = e instanceof ApiError ? resolveError(e) : null;
      if (e instanceof ApiError && (e.status === 404 || resolved?.key === 'common.not_found')) {
        setMissing(true);
        setOpen(false);
        return;
      }
      toast(t('common.error'), 'common.error');
    } finally {
      setBusy(false);
    }
  };

  if (missing) {
    return (
      <div data-cell="S39">
        <EmptyState title={<span data-copy-key="common.not_found">{t('common.not_found')}</span>} />
      </div>
    );
  }

  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        data-testid="delete-entry"
        className={touchTarget}
        onClick={() => setOpen(true)}
      >
        删除
      </Button>
      {open && (
        <Dialog
          open
          onClose={close}
          title={title}
          initialFocusRef={cancelRef}
          footer={
            <div className="flex justify-end gap-2">
              <Button
                ref={cancelRef}
                type="button"
                variant="secondary"
                data-testid="delete-entry-cancel"
                onClick={close}
              >
                取消
              </Button>
              <Button
                type="button"
                data-testid="delete-entry-confirm"
                disabled={busy}
                onClick={() => void confirm()}
              >
                删除
              </Button>
            </div>
          }
        />
      )}
    </>
  );
}
