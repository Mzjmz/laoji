'use client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useState } from 'react';
import { AppShell } from '@/components/shell/AppShell';
import { Button } from '@/components/ui/Button';
import { QuotaBadge } from '@/components/ui/QuotaBadge';
import { request } from '@/lib/api/client';
import { qk } from '@/lib/api/hooks';
import { useToast } from '@/components/ui/Toast';
import { t } from '@/lib/i18n';
import type { PrepCard } from '@/lib/prep/types';
import { CardColumn } from './CardColumn';
import { CardStage } from './CardStage';
import { FormBridge } from './FormBridge';
import { remember, remembered } from './model';

type View = 'analysis' | 'match';

export function PrepApp({ view = 'analysis', pollMs }: { view?: View; pollMs?: number }) {
  const qc = useQueryClient();
  const toast = useToast();
  const list = useQuery({
    queryKey: qk.jobCards,
    queryFn: () => request<{ items?: PrepCard[] }>('get', '/job-cards'),
  });
  const items = list.data?.items ?? [];
  const [selected, setSelected] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [liveProgress, setLiveProgress] = useState<number | null>(null);
  const onProgress = useCallback((n: number) => {
    setLiveProgress((prev) => (prev === n ? prev : n));
  }, []);
  useEffect(() => {
    if (!list.isFetched) return;
    const ids = (list.data?.items ?? []).map((c) => c.id).filter((id): id is string => !!id);
    const stored = remembered();
    const next = stored && ids.includes(stored) ? stored : (ids[0] ?? null);
    setSelected((cur) => {
      if (cur === '__new__') return cur;
      return cur && ids.includes(cur) ? cur : next;
    });
    setReady(true);
  }, [list.data, list.isFetched]);
  const choose = (id: string | null) => {
    setSelected(id);
    setLiveProgress(null);
    if (id && id !== '__new__') remember(id);
    else if (!id) remember(null);
  };
  return (
    <AppShell
      showAccount={false}
      topRight={<QuotaBadge quotaKey="jobprep_daily" />}
      secondary={null}
    >
      <div data-testid="prep-app" className="flex flex-col gap-4 lg:flex-row">
        <CardColumn
          items={items}
          selected={selected}
          liveProgress={liveProgress}
          onSelect={choose}
          onDeleted={(id) => {
            const idx = items.findIndex((c) => c.id === id);
            const rest = items.filter((c) => c.id !== id);
            const next = rest[idx]?.id ?? rest[idx - 1]?.id ?? null;
            choose(next);
            toast(t('prep.card_deleted'), 'prep.card_deleted');
            void qc.invalidateQueries({ queryKey: qk.jobCards });
            void qc.invalidateQueries({ queryKey: qk.quota });
          }}
        />
        <div data-testid="prep-stage" className="min-w-0 flex-1">
          {ready && !selected && <EmptyCards onCreate={() => choose('__new__')} />}
          {selected && selected !== '__new__' && (
            <CardStage id={selected} view={view} pollMs={pollMs} onProgress={onProgress} />
          )}
        </div>
      </div>
      {selected === '__new__' && (
        <FormBridge
          mode="create"
          card={null}
          jobsFull={false}
          onClose={() => choose(items[0]?.id ?? null)}
          onSaved={(card) => {
            choose(card.id ?? null);
            void qc.invalidateQueries({ queryKey: qk.jobCards });
          }}
        />
      )}
    </AppShell>
  );
}

function EmptyCards({ onCreate }: { onCreate: () => void }) {
  return (
    <div
      data-cell="S30"
      data-testid="empty-cards"
      className="flex flex-col items-center gap-4 py-16"
    >
      <p data-copy-key="prep.no_card" className="text-sm text-fg-2">
        {t('prep.no_card')}
      </p>
      <Button type="button" data-testid="empty-new" onClick={onCreate}>
        新建岗位卡
      </Button>
    </div>
  );
}
