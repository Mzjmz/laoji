'use client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useState } from 'react';
import { AppShell } from '@/components/shell/AppShell';
import { Button } from '@/components/ui/Button';
import { qk } from '@/lib/api/hooks';
import { listJobCards } from '@/lib/api/prep';
import { useToast } from '@/components/ui/Toast';
import { t } from '@/lib/i18n';
import { CardColumn } from './CardColumn';
import { CardStage } from './CardStage';
import { FormBridge } from './FormBridge';
import { chooseCardId, remember, remembered } from './model';

type View = 'analysis' | 'match' | 'questions';

export function PrepApp({ view = 'analysis', pollMs }: { view?: View; pollMs?: number }) {
  const qc = useQueryClient();
  const toast = useToast();
  const list = useQuery({
    queryKey: qk.jobCards,
    queryFn: () => listJobCards(),
  });
  const items = list.data?.items ?? [];
  const [selected, setSelected] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [liveProgress, setLiveProgress] = useState<number | null>(null);
  const [liveRunning, setLiveRunning] = useState(false);
  const onProgress = useCallback((n: number) => {
    setLiveProgress((prev) => (prev === n ? prev : n));
  }, []);
  const onRunning = useCallback((running: boolean) => {
    setLiveRunning((prev) => (prev === running ? prev : running));
  }, []);
  useEffect(() => {
    // S30 只在列表成功之后出现。加载中和失败不是「0 张卡」。
    if (!list.isSuccess) return;
    const ids = (list.data.items ?? []).map((c) => c.id).filter((id): id is string => !!id);
    const stored = remembered();
    setSelected((cur) => chooseCardId(ids, stored, cur));
    setReady(true);
  }, [list.data, list.isSuccess]);
  const choose = (id: string | null) => {
    setSelected(id);
    setLiveProgress(null);
    if (id && id !== '__new__') remember(id);
    else if (!id) remember(null);
  };
  return (
    <AppShell
      showAccount={false}
      title="面试准备"
      quotaKeys={view === 'questions' ? ['jobprep_daily', 'questions_daily'] : ['jobprep_daily']}
      secondary={null}
    >
      <div data-testid="prep-app" className="flex w-full flex-col gap-6 lg:flex-row">
        <CardColumn
          items={items}
          selected={selected}
          liveProgress={liveProgress}
          liveRunning={liveRunning}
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
        <div data-testid="prep-stage" className="min-w-0 w-full flex-1">
          {ready && list.isSuccess && !selected && (
            <EmptyCards onCreate={() => choose('__new__')} />
          )}
          {selected && selected !== '__new__' && (
            <CardStage
              id={selected}
              view={view}
              pollMs={pollMs}
              onProgress={onProgress}
              onRunning={onRunning}
              onBack={() => choose(items.find((c) => c.id && c.id !== selected)?.id ?? null)}
            />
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
