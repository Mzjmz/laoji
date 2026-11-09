'use client';
/** P05：对当前条目整理。成功后在对话框里用已合并的 OrganizeCompare 确认，确认前不入库。 */
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { ErrorText } from '@/components/ui/ErrorText';
import { QuotaBadge } from '@/components/ui/QuotaBadge';
import { useEntry } from '@/lib/knowledge/queries';
import { touchTarget } from '@/lib/responsive';
import { ComposerProvider, useComposer } from '../../_components/composer';
import { OrganizeActivity } from '../../_components/OrganizeActivity';
import { OrganizeCompare } from '../../_components/OrganizeCompare';
import { useOrganize } from '../../_components/use-organize';

export function EntryOrganizeAction({ entryId }: { entryId: string }) {
  return (
    <ComposerProvider>
      <EntryOrganizeInner entryId={entryId} />
    </ComposerProvider>
  );
}

function EntryOrganizeInner({ entryId }: { entryId: string }) {
  const entry = useEntry(entryId);
  const org = useOrganize();
  const c = useComposer();
  const [open, setOpen] = useState(false);
  const e = entry.data;

  useEffect(() => {
    if (open && !c.session) setOpen(false);
  }, [open, c.session]);

  const organize = async () => {
    if (!e?.space_id || org.exhausted || org.running) return;
    const body = { source: { entry_id: entryId } };
    const r = await org.run(body);
    if (!r) return;
    c.setSession({
      result: r,
      body,
      spaceId: e.space_id,
      categoryId: e.category_id,
      text: e.content_md,
    });
    setOpen(true);
  };

  const close = () => {
    setOpen(false);
    c.setSession(null);
  };

  return (
    <div className="flex flex-col gap-2" data-testid="entry-organize">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          data-testid="organize-entry"
          data-cell={org.exhausted ? 'S36' : undefined}
          className={touchTarget}
          disabled={!e?.space_id || org.exhausted || org.running}
          aria-busy={org.running || undefined}
          onClick={() => void organize()}
        >
          AI 整理此条目
        </Button>
        {org.running ? <OrganizeActivity phase="running" /> : null}
        <QuotaBadge quotaKey="organize_daily" className="max-w-full" />
      </div>
      {org.error && <ErrorText copyKey={org.error.key} vars={org.error.vars} />}
      <Dialog
        open={open && !!c.session}
        onClose={close}
        title="AI 整理此条目"
        className="max-h-[90vh] max-w-4xl overflow-y-auto"
      >
        {c.session ? <OrganizeCompare /> : null}
      </Dialog>
    </div>
  );
}
