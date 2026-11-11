'use client';
import Link from 'next/link';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { ErrorText } from '@/components/ui/ErrorText';
import { DetailGate, isDetailMissing, type DetailPhase } from '@/components/ui/DetailStatus';
import { QuotaBlockedClick } from '@/components/ui/QuotaBlockedClick';
import {
  canRetryJobCard,
  POLL_MS,
  qk,
  useJobCard,
  useJobCardAction,
  useQuota,
} from '@/lib/api/hooks';
import { patchChecklist } from '@/lib/api/prep';
import { ApiError, handleApiError } from '@/lib/errors';
import { t, type CopyKey } from '@/lib/i18n';
import { showsJ19bAfterJ14 } from '@/lib/prep/j14-reupload';
import type { PrepCard } from '@/lib/prep/types';
import { track } from '@/lib/track';
import { AnalysisView } from './AnalysisView';
import { FormBridge } from './FormBridge';
import { MatchView } from './MatchView';
import { QuestionsView } from './QuestionsView';

type View = 'analysis' | 'match' | 'questions';

const NOTICES: Partial<Record<NonNullable<PrepCard['notice']>, { cell: string; key: CopyKey }>> = {
  pending: { cell: 'J17', key: 'prep.resume_pending' },
  parse_failed: { cell: 'J21', key: 'prep.resume_parse_failed' },
  redact_failed: { cell: 'J14', key: 'prep.resume_redact_failed' },
  updated: { cell: 'J19a', key: 'prep.resume_updated' },
  updated_free: { cell: 'J19b', key: 'prep.resume_updated_free' },
  retry_expired: { cell: 'J23', key: 'prep.retry_expired' },
  retry_limit_card: { cell: 'J16a', key: 'prep.retry_limit_card' },
  retry_limit_user: { cell: 'J16b', key: 'prep.retry_limit_user' },
  too_fast: { cell: 'J8', key: 'prep.too_fast' },
  circuit: { cell: 'S35', key: 'prep.circuit_open' },
};

function isRedacting(e: unknown) {
  return e instanceof ApiError && e.code === 'STATE_CONFLICT' && e.details.reason === 'redacting';
}

/**
 * 解析步骤 3（备战清单）。skipped 画成灰态且不可点，不标「即将开放」。
 * ok 时是链接，点进去看匹配页上的清单。
 */
function PlanStep({
  status,
}: {
  status: NonNullable<PrepCard['step_status']>['plan'] | undefined;
}) {
  if (status === 'skipped') {
    return (
      <span
        data-step="plan"
        data-testid="step-plan"
        data-status="skipped"
        aria-disabled="true"
        className="cursor-not-allowed text-fg-3 line-through"
      >
        备战清单
      </span>
    );
  }
  if (status === 'ok') {
    return (
      <Link
        href="/prep/match"
        data-step="plan"
        data-testid="step-plan"
        data-status="ok"
        className="text-primary-deep"
      >
        备战清单
      </Link>
    );
  }
  return null;
}

export function CardStage({
  id,
  view,
  pollMs,
  onProgress,
  onBack,
}: {
  id: string;
  view: View;
  pollMs?: number;
  onProgress?: (n: number) => void;
  onBack?: () => void;
}) {
  const q = useJobCard(id, { pollMs });
  const card = q.data as PrepCard | undefined;
  const gen = useJobCardAction(id, 'breakdown');
  const retry = useJobCardAction(id, 'retry');
  const quota = useQuota();
  const job = quota.item('jobprep_daily');
  const qc = useQueryClient();
  const [inline, setInline] = useState<{ key: CopyKey; text: string } | null>(null);
  const [holdRedact, setHoldRedact] = useState(false);
  const [regen, setRegen] = useState(false);
  const [form, setForm] = useState<'edit' | 'resume' | null>(null);
  const [checkError, setCheckError] = useState<unknown>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const tracked = useRef(new Set<string>());
  const report = (e: unknown) => {
    if (isRedacting(e)) {
      setHoldRedact(true);
      setInline({ key: 'prep.resume_pending', text: t('prep.resume_pending') });
      return;
    }
    const r = handleApiError(e, 'prep', { 功能: '岗位解析' });
    setInline({ key: r.key, text: r.text });
  };
  useEffect(() => {
    if (card) onProgress?.(card.progress ?? 0);
  }, [card, onProgress]);
  // 脱敏未完成时继续拉卡片。状态变成 ok 后按钮恢复，不在这里自动发起解析。
  useEffect(() => {
    if (card?.redact_status !== 'pending') return;
    const timer = window.setInterval(() => {
      void qc.invalidateQueries({ queryKey: qk.jobCard(id) });
    }, pollMs ?? POLL_MS);
    return () => window.clearInterval(timer);
  }, [card?.redact_status, id, pollMs, qc]);
  const phase: DetailPhase = q.isError
    ? isDetailMissing(q.error)
      ? 'missing'
      : 'failed'
    : q.isPending || !card
      ? 'pending'
      : 'ready';
  if (phase !== 'ready' || !card) {
    return (
      <DetailGate
        phase={phase === 'ready' ? 'pending' : phase}
        onRetry={() => void q.refetch()}
        onBack={onBack}
        pendingId="card-detail-pending"
        failedId="card-detail-failed"
      />
    );
  }
  const running = card.phase === 'running' || card.analyze_status === 'generating';
  const awaiting = canRetryJobCard(card);
  const exhausted = !!job && (job.remaining ?? 0) <= 0 && !awaiting;
  const redactPending = card.redact_status === 'pending';
  const pending = card.notice === 'pending' || holdRedact || redactPending;
  const checklist = card.plan?.checklist ?? [];
  async function runGenerate() {
    if (card?.redact_status === 'pending') return;
    const releaseHold = quota.holdOne('jobprep_daily');
    try {
      await gen.mutateAsync();
      setInline(null);
      setHoldRedact(false);
    } catch (e) {
      report(e);
      void qc.invalidateQueries({ queryKey: qk.jobCard(id) });
    } finally {
      releaseHold();
      void quota.refresh();
    }
  }
  // mock notice 优先。没有 notice 时，J19b 只看服务端 j14_free_pending。
  const notice =
    (card.notice ? NOTICES[card.notice] : undefined) ??
    (showsJ19bAfterJ14(card)
      ? { cell: 'J19b', key: 'prep.resume_updated_free' as const }
      : card.redact_status === 'failed'
        ? { cell: 'J14', key: 'prep.resume_redact_failed' as const }
        : undefined);
  return (
    <div data-testid="card-stage">
      <header className="mb-3">
        <p className="text-xs text-fg-3">面试准备 · {card.title}</p>
        <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-base text-ink">
            {view === 'match' ? '简历匹配度' : view === 'questions' ? '面试押题' : '岗位解析'}
          </h1>
          {job && (
            <span className="text-xs text-fg-3" data-testid="quota-left">
              岗位解析今日剩 {job.remaining}/{job.limit}
            </span>
          )}
        </div>
        <p className="mt-1 text-xs text-fg-3">
          {view === 'questions' ? '六类考察点' : '由 JD 生成 · 可重新生成（计次）'}
        </p>
      </header>
      <div className="mb-3 flex gap-3 text-sm">
        <Link
          href="/prep"
          data-testid="tab-analysis"
          className={view === 'analysis' ? 'text-primary-deep' : 'text-fg-2'}
        >
          1a 岗位拆解
        </Link>
        <Link
          href="/prep/match"
          data-testid="tab-match"
          className={view === 'match' ? 'text-primary-deep' : 'text-fg-2'}
        >
          1c 简历匹配度
        </Link>
        <PlanStep status={card.step_status?.plan} />
      </div>
      {redactPending && (
        <div className="mb-3">
          <div data-testid="resume-field" className="text-sm text-ink">
            简历附件 · 可选
          </div>
          <p data-cell="J17" data-copy-key="prep.resume_pending" className="mt-1 text-xs text-fg-2">
            <span
              aria-hidden
              className="mr-2 inline-block h-2 w-2 animate-pulse rounded-pill bg-primary"
            />
            {t('prep.resume_pending')}
          </p>
        </div>
      )}
      {notice && (
        <p data-cell={notice.cell} data-copy-key={notice.key} className="mb-3 text-sm text-fg-2">
          {notice.key === 'prep.resume_pending' && (
            <span
              aria-hidden
              className="mr-2 inline-block h-2 w-2 animate-pulse rounded-pill bg-primary"
            />
          )}
          {t(notice.key)}
        </p>
      )}
      {inline && (
        <p
          className="mb-2 text-sm text-pink-deep"
          data-copy-key={inline.key}
          data-cell={inline.key === 'prep.resume_pending' ? 'J17' : undefined}
          data-testid="inline-error"
        >
          {inline.text}
        </p>
      )}
      {view !== 'questions' && exhausted && (
        <p data-cell="S36" data-copy-key="quota.exhausted" className="mb-2 text-sm text-pink-deep">
          {t('quota.exhausted', { 功能: '岗位解析' })}
        </p>
      )}
      {view === 'questions' ? (
        <QuestionsView card={card} />
      ) : view === 'analysis' ? (
        <AnalysisView card={card} />
      ) : (
        <MatchView
          card={card}
          onUpload={(intent) => setForm(intent === 'resume' ? 'resume' : 'edit')}
          onToggle={async (item, done) => {
            setCheckError(null);
            try {
              const items = checklist.map((it) =>
                it.id === item.id ? { ...it, done } : { ...it, done: !!it.done },
              );
              const next = await patchChecklist(id, items);
              qc.setQueryData(qk.jobCard(id), next);
              if (done && !tracked.current.has(item.id)) {
                tracked.current.add(item.id);
                track('checklist_item_check', { job_card_id: id, checklist_item_id: item.id });
              }
            } catch (e) {
              setCheckError(e);
            }
          }}
        />
      )}
      {checkError instanceof ApiError ? (
        <ErrorText error={checkError} ctx="prep" />
      ) : checkError ? (
        <ErrorText copyKey="common.error" />
      ) : null}
      {view !== 'questions' && (
        <div className="mt-4 flex flex-wrap gap-2">
          {running && (
            <p
              data-cell="J24"
              data-copy-key="prep.task_in_progress"
              className="w-full text-sm text-fg-2"
            >
              {t('prep.task_in_progress')}
            </p>
          )}
          {awaiting && (
            <Button
              type="button"
              data-testid="retry-step"
              variant="secondary"
              disabled={running}
              onClick={() => {
                void quota.refresh();
                void retry.mutateAsync().catch((e) => {
                  report(e);
                  void qc.invalidateQueries({ queryKey: qk.jobCard(id) });
                });
              }}
            >
              重试此步
            </Button>
          )}
          <QuotaBlockedClick blocked={exhausted} quotaKey="jobprep">
            <Button
              type="button"
              data-testid="generate"
              className={exhausted ? 'pointer-events-none' : undefined}
              disabled={exhausted || running || pending}
              onClick={() => {
                if (exhausted || running || pending) return;
                if (awaiting) setRegen(true);
                else void runGenerate();
              }}
            >
              {card.analyze_status === 'none' ? '生成' : '重新生成'}
            </Button>
          </QuotaBlockedClick>
        </div>
      )}
      {view !== 'questions' && regen && (
        <Dialog
          open
          onClose={() => setRegen(false)}
          title="重新生成这张卡？"
          initialFocusRef={cancelRef}
          footer={
            <>
              <Button
                ref={cancelRef}
                variant="secondary"
                type="button"
                onClick={() => setRegen(false)}
              >
                取消
              </Button>
              <Button
                type="button"
                data-testid="regen-confirm"
                onClick={() => {
                  setRegen(false);
                  void runGenerate();
                }}
              >
                确认重新生成
              </Button>
            </>
          }
        >
          <p data-cell="J25" data-copy-key="prep.regenerate_confirm">
            {t('prep.regenerate_confirm')}
          </p>
        </Dialog>
      )}
      {form != null && (
        <FormBridge
          mode="edit"
          card={card}
          jobsFull={false}
          focusResume={form === 'resume'}
          onClose={() => setForm(null)}
          onSaved={() => setForm(null)}
        />
      )}
    </div>
  );
}
