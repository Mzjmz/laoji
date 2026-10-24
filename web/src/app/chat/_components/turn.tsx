'use client';
/** 三条对话共用：流式（FE-A streamMessage）、气泡、引用 [n]、中断重试、输入框。 */
import Link from 'next/link';
import { useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { ErrorText } from '@/components/ui/ErrorText';
import { Textarea } from '@/components/ui/Input';
import { XiaojiMini, XiaojiPose } from '@/components/ui/Xiaoji';
import { QUOTA_LABEL, useQuota } from '@/lib/api/hooks';
import { sendStream, type Citation, type Message } from '@/lib/chat/api';
import { ApiError, handleApiError, type ApiErrorBody } from '@/lib/errors';
import { t } from '@/lib/i18n';
import { useToast } from '@/components/ui/Toast';

const BREAK = new Set(['INTERRUPTED', 'AI_TIMEOUT', 'AI_UPSTREAM_ERROR']);

/** 气泡文案。上游错误落成 status=failed；断流是 interrupted。熔断没有消息状态。 */
function breakCopyKey(status: Message['status']): 'ai.failed' | 'qa.interrupted' {
  return status === 'failed' ? 'ai.failed' : 'qa.interrupted';
}

/** 本轮若已落下 assistant，重试用它的 id；熔断未落消息时没有失败回合 id。 */
export function failedTurnId(messages: Message[]): string | undefined {
  const last = messages.at(-1);
  return last?.role === 'assistant' ? last.id : undefined;
}

export function useTurn(onSettled: (convId: string) => Promise<unknown> | unknown) {
  const quota = useQuota();
  const toast = useToast();
  const [live, setLive] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<ApiError | null>(null);
  const abortRef = useRef<(() => void) | null>(null);
  const lastRef = useRef<{ convId: string; content: string; fileIds?: string[] } | null>(null);
  const send = (convId: string, content: string, retryOf?: string, fileIds?: string[]) => {
    lastRef.current = { convId, content, fileIds };
    setBusy(true);
    setLive('');
    setErr(null);
    const run = sendStream(
      convId,
      {
        content,
        ...(retryOf ? { retry_of: retryOf } : {}),
        ...(fileIds?.length ? { file_ids: fileIds } : {}),
      },
      {
        onDelta: (chunk) => setLive((s) => s + chunk),
        onDone: (d) => {
          const n = d.quota_remaining ?? 0;
          if (quota.applyRemaining('qa_daily', n, d.warn80))
            toast(t('quota.warn80', { 功能: QUOTA_LABEL.qa_daily, n }), 'quota.warn80');
        },
        onError: (e) => {
          if (BREAK.has(e.code)) return;
          const api = new ApiError(e.code === 'QUOTA_EXCEEDED' ? 429 : 400, e as ApiErrorBody);
          handleApiError(api, 'qa', { 功能: QUOTA_LABEL.qa_daily });
          setErr(api);
        },
      },
    );
    abortRef.current = run.abort;
    void run.done.finally(async () => {
      setBusy(false);
      setLive('');
      await onSettled(convId);
    });
  };
  const retry = (retryOf?: string) => {
    const prev = lastRef.current;
    if (!prev) return;
    send(prev.convId, prev.content, retryOf, prev.fileIds);
  };
  const exhausted = quota.item('qa_daily')?.remaining === 0;
  return { live, busy, err, send, retry, stop: () => abortRef.current?.(), exhausted };
}

/** 熔断走错误态（ai.circuit_open）并给重试；其余错误只出红字。 */
export function TurnFailure({
  err,
  messages,
  onRetry,
}: {
  err: ApiError | null;
  messages: Message[];
  onRetry: (retryOf?: string) => void;
}) {
  if (!err) return null;
  const retryOf = failedTurnId(messages);
  return (
    <div
      data-cell={err.code === 'AI_CIRCUIT_OPEN' ? 'S35' : undefined}
      className="flex flex-col items-start gap-2"
    >
      <ErrorText error={err} ctx="qa" vars={{ 功能: QUOTA_LABEL.qa_daily }} />
      {err.code === 'AI_CIRCUIT_OPEN' && (
        <Button
          type="button"
          size="sm"
          variant="secondary"
          className="min-h-11"
          onClick={() => onRetry(retryOf)}
        >
          重试
        </Button>
      )}
    </div>
  );
}

export function RichText({ content, citations }: { content: string; citations?: Citation[] }) {
  const parts = content.split(/(\[\d+\])/g);
  return (
    <p className="whitespace-pre-wrap break-words text-sm text-ink">
      {parts.map((part, i) => {
        const m = /^\[(\d+)\]$/.exec(part);
        if (!m) return <span key={i}>{part}</span>;
        const n = Number(m[1]);
        const hit = citations?.[n - 1];
        return hit?.entry_id ? (
          <Link
            key={i}
            href={`/knowledge/entries/${hit.entry_id}`}
            data-cite={n}
            className="text-primary-deep"
          >
            [{n}]
          </Link>
        ) : (
          <span key={i} data-cite={n}>
            [{n}]
          </span>
        );
      })}
    </p>
  );
}

export function ScopeCard({ payload }: { payload: Record<string, unknown> }) {
  const [confirmed, setConfirmed] = useState(payload.confirmed === true);
  const [editing, setEditing] = useState(false);
  return (
    <div data-testid="scope-card" className="mt-2 min-w-0 rounded bg-card p-4 shadow-card">
      <p className="text-sm text-ink">范围确认卡片</p>
      <p className="break-words text-xs text-fg-2">
        {String(payload.book_title ?? '')} · {String(payload.pages ?? 12)} 页 ·{' '}
        {String(payload.purpose ?? '读书笔记')}
      </p>
      {editing && <p className="text-xs text-fg-2">可以改章节、用途和页数。</p>}
      <div className="mt-2 flex flex-wrap gap-2">
        {confirmed ? (
          <span className="text-xs text-green-deep">已确认</span>
        ) : (
          <Button type="button" size="sm" className="min-h-11" onClick={() => setConfirmed(true)}>
            确认范围
          </Button>
        )}
        <Button
          type="button"
          size="sm"
          variant="secondary"
          className="min-h-11"
          onClick={() => setEditing(true)}
        >
          修改
        </Button>
      </div>
    </div>
  );
}

export function Bubbles({
  messages,
  live,
  busy,
  onRetry,
  onFeedback,
  onSave,
}: {
  messages: Message[];
  live: string;
  busy: boolean;
  onRetry: (m: Message) => void;
  onFeedback: (m: Message, feedback: 'up' | 'down' | null) => void;
  onSave?: (m: Message) => void;
}) {
  return (
    <div className="flex flex-col gap-4">
      {messages.map((m) => (
        <article
          key={m.id}
          data-role={m.role}
          data-status={m.status}
          data-id={m.id}
          className="flex min-w-0 gap-2"
        >
          {m.role === 'assistant' && <XiaojiMini size={24} />}
          <div
            className={
              m.role === 'user'
                ? 'ml-auto min-w-0 max-w-full break-words rounded bg-primary-soft px-4 py-2'
                : 'min-w-0 max-w-full break-words rounded bg-muted px-4 py-2'
            }
          >
            <RichText content={m.content ?? ''} citations={m.citations} />
            {m.no_kb_hit && (
              <div data-cell="S13">
                <p data-copy-key="qa.no_kb" className="text-xs text-fg-2">
                  {t('qa.no_kb')}
                </p>
                <p data-copy-key="qa.non_kb_tag" className="text-xs text-orange-deep">
                  {t('qa.non_kb_tag')}
                </p>
              </div>
            )}
            {!!m.citations?.length && !m.no_kb_hit && (
              <ul className="mt-2 flex flex-col gap-1">
                {m.citations.map((c, i) => (
                  <li key={`${c.entry_id}-${i}`} className="min-w-0 break-words">
                    <Link
                      href={`/knowledge/entries/${c.entry_id}`}
                      data-cite-card={i + 1}
                      className="inline-flex min-h-11 items-center break-words text-xs text-primary-deep"
                    >
                      [{i + 1}] {c.title}
                    </Link>
                    <span className="text-xs text-fg-3"> {c.snippet}</span>
                  </li>
                ))}
              </ul>
            )}
            {(m.status === 'interrupted' || m.status === 'failed') && (
              <div data-cell="S14" className="mt-2 flex flex-col items-start gap-2">
                <ErrorText copyKey={breakCopyKey(m.status)} />
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  className="min-h-11"
                  onClick={() => onRetry(m)}
                >
                  重试
                </Button>
              </div>
            )}
            {m.role === 'assistant' && m.status === 'ok' && (
              <div className="mt-2 flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="min-h-11"
                  aria-pressed={m.feedback === 'up'}
                  onClick={() => onFeedback(m, m.feedback === 'up' ? null : 'up')}
                >
                  赞
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="min-h-11"
                  aria-pressed={m.feedback === 'down'}
                  onClick={() => onFeedback(m, m.feedback === 'down' ? null : 'down')}
                >
                  踩
                </Button>
                {onSave && (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="min-h-11"
                    onClick={() => onSave(m)}
                  >
                    存为条目
                  </Button>
                )}
              </div>
            )}
            {m.card_type === 'scope_confirm' && m.card_payload && (
              <ScopeCard payload={m.card_payload as Record<string, unknown>} />
            )}
          </div>
        </article>
      ))}
      {busy && (
        <div
          data-testid="organizing"
          role="status"
          className="flex min-w-0 flex-wrap items-center gap-2 break-words text-xs text-fg-2"
        >
          <XiaojiPose pose="think" size={48} />
          <span className="inline-block h-2 w-2 rounded-full bg-blue" />
          <span className="inline-block h-2 w-2 rounded-full bg-pink" />
          <span className="inline-block h-2 w-2 rounded-full bg-orange" />
          {live || '老己正在组织语言…'}
        </div>
      )}
    </div>
  );
}

export function Composer({
  value,
  onChange,
  onSubmit,
  max,
  disabled,
  busy,
  onStop,
  placeholder,
}: {
  value: string;
  onChange: (v: string) => void;
  onSubmit: (v: string) => void;
  max: number;
  disabled?: boolean;
  busy?: boolean;
  onStop: () => void;
  placeholder: string;
}) {
  const over = Array.from(value).length > max;
  const empty = !value.trim();
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (disabled || busy || empty || over) return;
        onSubmit(value);
      }}
      className="flex w-full min-w-0 flex-col gap-2"
    >
      <Textarea
        data-testid="composer"
        aria-label={placeholder}
        value={value}
        maxCount={max}
        disabled={disabled || busy}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
      />
      <div className="flex items-center justify-end gap-2">
        {busy ? (
          <Button type="button" variant="secondary" size="sm" className="min-h-11" onClick={onStop}>
            停止
          </Button>
        ) : (
          <Button type="submit" size="sm" className="min-h-11" disabled={disabled || empty || over}>
            发送
          </Button>
        )}
      </div>
    </form>
  );
}

export function Disclaimer() {
  return (
    <p data-copy-key="ai.disclaimer" className="text-xs text-fg-3">
      {t('ai.disclaimer')}
    </p>
  );
}

/** 被中断的那条回答对应的上一条用户内容，用来带 retry_of 重发。 */
export function userContentBefore(messages: Message[], assistantId: string) {
  const i = messages.findIndex((m) => m.id === assistantId);
  for (let j = i - 1; j >= 0; j--)
    if (messages[j]?.role === 'user') return messages[j]?.content ?? '';
  return '';
}
