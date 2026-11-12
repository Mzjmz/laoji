'use client';
/** 三条对话共用：流式（FE-A streamMessage）、气泡、引用 [n]、中断重试、输入框。 */
import Link from 'next/link';
import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Button } from '@/components/ui/Button';
import { ErrorText } from '@/components/ui/ErrorText';
import { Textarea } from '@/components/ui/Input';
import { XiaojiMini, XiaojiPose } from '@/components/ui/Xiaoji';
import { QUOTA_LABEL, useQuota } from '@/lib/api/hooks';
import { sendStream, type Citation, type Message } from '@/lib/chat/api';
import { ApiError, handleApiError, type ApiErrorBody } from '@/lib/errors';
import { t } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { useToast } from '@/components/ui/Toast';
import { ElapsedLine } from './elapsed';

const BREAK = new Set(['INTERRUPTED', 'AI_TIMEOUT', 'AI_UPSTREAM_ERROR']);
/** toApiError 在响应不是 JSON 时只留下 HTTP statusText。那不是对照表里的 JSON 错误体。 */
const GATEWAY_STATUS_TEXT = new Set([
  'Internal Server Error',
  'Bad Gateway',
  'Service Unavailable',
  'Gateway Timeout',
]);

/**
 * SSE 中途的 error 可能缺 message、details 或 request_id，甚至 JSON 被截断后只剩 code。
 * 非 JSON 兜底只留下网关 statusText，那种才不是对照表里的 JSON 错误体。
 */
function jsonInternalError(e: { code?: string; message?: unknown }): boolean {
  if (e.code !== 'INTERNAL_ERROR') return false;
  const body = e as { details?: unknown; request_id?: unknown; message?: unknown };
  if (body.details !== undefined || body.request_id !== undefined) return true;
  if (typeof body.message !== 'string' || body.message.length === 0) return true;
  return !GATEWAY_STATUS_TEXT.has(body.message);
}

const USER_STOPPED_KEY = 'laoji.chat.user-stopped';
const EMPTY_STOPPED = new Set<string>();
let stoppedRaw: string | null = null;
let stoppedIds: ReadonlySet<string> = EMPTY_STOPPED;
let shownMessages: readonly Message[] = [];
/** 点停止那一刻已经在列表里的 interrupted id。之后新落下的才记成用户停止。 */
let stopBaseline: ReadonlySet<string> | null = null;
const stoppedListen = new Set<() => void>();

function readStoppedRaw(): string {
  if (typeof window === 'undefined') return '';
  try {
    return window.localStorage.getItem(USER_STOPPED_KEY) ?? '';
  } catch {
    return '';
  }
}

function parseStopped(raw: string): ReadonlySet<string> {
  if (!raw) return EMPTY_STOPPED;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return EMPTY_STOPPED;
    const ids = new Set<string>();
    for (const id of parsed) if (typeof id === 'string' && id) ids.add(id);
    return ids.size > 0 ? ids : EMPTY_STOPPED;
  } catch {
    return EMPTY_STOPPED;
  }
}

function userStoppedMessageIds(): ReadonlySet<string> {
  const raw = readStoppedRaw();
  if (raw === stoppedRaw) return stoppedIds;
  stoppedRaw = raw;
  stoppedIds = parseStopped(raw);
  return stoppedIds;
}

function serverUserStoppedIds(): ReadonlySet<string> {
  return EMPTY_STOPPED;
}

function subscribeUserStopped(fn: () => void): () => void {
  stoppedListen.add(fn);
  return () => void stoppedListen.delete(fn);
}

function writeStopped(ids: Set<string>) {
  const list = [...ids].slice(-40);
  const raw = JSON.stringify(list);
  try {
    window.localStorage.setItem(USER_STOPPED_KEY, raw);
  } catch {
    /* 写不进时这次页面仍用内存里的集合 */
  }
  stoppedRaw = raw;
  stoppedIds = list.length > 0 ? new Set(list) : EMPTY_STOPPED;
  stoppedListen.forEach((fn) => fn());
}

function rememberUserStopped(id: string) {
  if (!id || userStoppedMessageIds().has(id)) return;
  const next = new Set(userStoppedMessageIds());
  next.add(id);
  writeStopped(next);
}

function interruptedIds(messages: readonly Message[]): Set<string> {
  const ids = new Set<string>();
  for (const message of messages) {
    if (message.id && message.status === 'interrupted') ids.add(message.id);
  }
  return ids;
}

/** 测试重置。清掉本地记录，避免下一例把别人的停止句当成 qa.interrupted。 */
export function clearUserStoppedIds() {
  stopBaseline = null;
  shownMessages = [];
  stoppedRaw = '';
  stoppedIds = EMPTY_STOPPED;
  try {
    window.localStorage.removeItem(USER_STOPPED_KEY);
  } catch {
    /* 没有 localStorage 时内存已经清空 */
  }
  stoppedListen.forEach((fn) => fn());
}

/**
 * 气泡主句。上游错误是 ai.failed。断流仍是 qa.interrupted。
 * 用户停止的 interrupted 用 common.stopped。消息 id 记在本地，刷新后不再变回 qa.interrupted。
 */
function breakCopyKey(
  status: Message['status'],
  userStopped: boolean,
): 'ai.failed' | 'qa.interrupted' | 'common.stopped' {
  if (status === 'failed') return 'ai.failed';
  return userStopped ? 'common.stopped' : 'qa.interrupted';
}

function useUserStoppedIds(messages: Message[], stopped: boolean): ReadonlySet<string> {
  shownMessages = messages;
  const stored = useSyncExternalStore(
    subscribeUserStopped,
    userStoppedMessageIds,
    serverUserStoppedIds,
  );
  const fresh: string[] = [];
  if (stopped && stopBaseline) {
    for (const message of messages) {
      if (
        message.role === 'assistant' &&
        message.status === 'interrupted' &&
        message.id &&
        !stopBaseline.has(message.id)
      ) {
        fresh.push(message.id);
      }
    }
  }
  const freshKey = fresh.join('\n');
  useEffect(() => {
    if (!freshKey) return;
    for (const id of freshKey.split('\n')) rememberUserStopped(id);
  }, [freshKey]);
  if (fresh.length === 0 || fresh.every((id) => stored.has(id))) return stored;
  const merged = new Set(stored);
  for (const id of fresh) merged.add(id);
  return merged;
}

/** 本轮若已落下 assistant，重试用它的 id；熔断未落消息时没有失败回合 id。 */
export function failedTurnId(messages: Message[]): string | undefined {
  const last = messages.at(-1);
  return last?.role === 'assistant' ? last.id : undefined;
}

const bareGateway = (e: object) =>
  'details' in e &&
  !!e.details &&
  typeof e.details === 'object' &&
  (e.details as { source?: unknown }).source === 'bare_gateway';

export function useTurn(onSettled: (convId: string) => Promise<unknown> | unknown) {
  const quota = useQuota();
  const toast = useToast();
  const [live, setLive] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<ApiError | null>(null);
  const [inline, setInline] = useState<ApiError | null>(null);
  // 本轮是用户点了停止。新一轮发送时清掉。
  const [stopped, setStopped] = useState(false);
  const abortRef = useRef<(() => void) | null>(null);
  const lastRef = useRef<{ convId: string; content: string; fileIds?: string[] } | null>(null);
  const send = (convId: string, content: string, retryOf?: string, fileIds?: string[]) => {
    lastRef.current = { convId, content, fileIds };
    setBusy(true);
    setLive('');
    setErr(null);
    setInline(null);
    stopBaseline = null;
    setStopped(false);
    // 预留一发生就把顶栏剩余减 1，并拉 GET /quota。不改气泡和停止。
    const releaseHold = quota.holdOne('qa_daily');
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
          releaseHold();
          const n = d.quota_remaining ?? 0;
          if (quota.applyRemaining('qa_daily', n, d.warn80))
            toast(t('quota.warn80', { 功能: QUOTA_LABEL.qa_daily, n }), 'quota.warn80');
        },
        onError: (e) => {
          releaseHold();
          void quota.refresh();
          if (e.code === 'AI_TIMEOUT') {
            setInline(new ApiError(504, { code: 'AI_TIMEOUT', message: e.message ?? '' }));
            return;
          }
          if (bareGateway(e)) {
            setInline(
              new ApiError(502, {
                code: 'INTERNAL_ERROR',
                message: 'gateway',
                details: 'details' in e ? e.details : undefined,
              }),
            );
            return;
          }
          if (BREAK.has(e.code)) return;
          const api = new ApiError(e.code === 'QUOTA_EXCEEDED' ? 429 : 400, e as ApiErrorBody);
          // 这两类已经由 TurnFailure 画气泡红字。再 toast 会变成同一句出现两次。
          const inBubbleOnly = e.code === 'QUOTA_EXCEEDED' || jsonInternalError(e);
          if (!inBubbleOnly) handleApiError(api, 'qa', { 功能: QUOTA_LABEL.qa_daily });
          setErr(api);
        },
      },
    );
    abortRef.current = run.abort;
    void run.done.finally(async () => {
      releaseHold();
      void quota.refresh();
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
  const stop = () => {
    if (!busy) return;
    stopBaseline = interruptedIds(shownMessages);
    setStopped(true);
    abortRef.current?.();
  };
  return { live, busy, err, inline, stopped, send, retry, stop, exhausted };
}

/** 失败或已停止主文案下方的 12px 说明。common.no_charge 已在附录 F。 */
export function NoChargeNote() {
  return (
    <p data-copy-key="common.no_charge" className="text-xs text-fg-3">
      {t('common.no_charge')}
    </p>
  );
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
        <>
          <NoChargeNote />
          <Button
            type="button"
            size="sm"
            variant="secondary"
            className="min-h-11"
            data-copy-key="common.retry"
            onClick={() => onRetry(retryOf)}
          >
            {t('common.retry')}
          </Button>
        </>
      )}
    </div>
  );
}

const FENCE = /^\s*```/;

/** 只接受没有空白和控制字符的 https://。其它写法保持原文字。 */
function httpsHref(dest: string): string | null {
  const href = dest.trim();
  if (!/^https:\/\/\S+$/.test(href) || /["'<>`]/.test(href)) return null;
  for (let i = 0; i < href.length; i += 1) {
    const code = href.charCodeAt(i);
    if (code < 32 || code === 127) return null;
  }
  return href;
}

/** 同一行上的 [label](dest)。跨行或不闭合则不算，避免流式半成品抛错或吞掉后面的 [n]。 */
function bracketSpan(
  text: string,
  start: number,
): { label: string; dest: string; end: number } | null {
  if (text[start] !== '[') return null;
  const close = text.indexOf(']', start + 1);
  if (close < 0 || text[close + 1] !== '(') return null;
  const end = text.indexOf(')', close + 2);
  if (end < 0 || text.slice(start, end).includes('\n')) return null;
  return { label: text.slice(start + 1, close), dest: text.slice(close + 2, end), end: end + 1 };
}

function citeNode(n: number, citations: Citation[] | undefined, key: string) {
  const hit = citations?.[n - 1];
  const label = `[${n}]`;
  return hit?.entry_id ? (
    <Link
      key={key}
      href={`/knowledge/entries/${hit.entry_id}`}
      data-cite={n}
      className="text-primary-deep"
    >
      {label}
    </Link>
  ) : (
    <span key={key} data-cite={n}>
      {label}
    </span>
  );
}

/** 行内只产出 React 文本节点。原始 HTML 不解析；图片留下 alt 和地址，不生成 img。 */
function parseInline(text: string, citations: Citation[] | undefined, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  let buf = '';
  let i = 0;
  let n = 0;
  const flush = () => {
    if (!buf) return;
    out.push(buf);
    buf = '';
  };
  while (i < text.length) {
    if (text.startsWith('![', i)) {
      const img = bracketSpan(text, i + 1);
      if (img) {
        buf += text.slice(i, img.end);
        i = img.end;
        continue;
      }
    }
    if (text[i] === '[') {
      const link = bracketSpan(text, i);
      if (link) {
        const href = httpsHref(link.dest);
        if (href) {
          flush();
          out.push(
            <a
              key={`${key}-a${n}`}
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className="text-primary-deep"
            >
              {link.label}
            </a>,
          );
          n += 1;
        } else buf += text.slice(i, link.end);
        i = link.end;
        continue;
      }
      const cite = /^\[(\d+)\]/.exec(text.slice(i));
      if (cite && text[i + cite[0].length] !== '(') {
        flush();
        out.push(citeNode(Number(cite[1]), citations, `${key}-c${n}`));
        n += 1;
        i += cite[0].length;
        continue;
      }
    }
    buf += text[i];
    i += 1;
  }
  flush();
  return out;
}

function pipeCells(line: string): string[] {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|')) s = s.slice(0, -1);
  return s.split('|').map((cell) => cell.trim());
}

function isRule(line: string): boolean {
  if (!line.includes('|')) return false;
  const cells = pipeCells(line);
  return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell));
}

function tableAt(lines: string[], index: number): boolean {
  const next = lines[index + 1];
  return next != null && (lines[index] ?? '').includes('|') && isRule(next);
}

function renderRich(content: string, citations?: Citation[]): ReactNode[] {
  const lines = content.replace(/\r\n?/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let i = 0;
  let k = 0;
  while (i < lines.length) {
    const line = lines[i] ?? '';
    if (FENCE.test(line)) {
      const code: string[] = [];
      i += 1;
      while (i < lines.length && !FENCE.test(lines[i] ?? '')) {
        code.push(lines[i] ?? '');
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push(
        <pre key={`code-${k}`} className="overflow-x-auto rounded bg-muted p-2 text-xs">
          <code>{code.join('\n')}</code>
        </pre>,
      );
      k += 1;
      continue;
    }
    if (tableAt(lines, i)) {
      const head = pipeCells(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && (lines[i] ?? '').includes('|') && !FENCE.test(lines[i] ?? '')) {
        rows.push(pipeCells(lines[i] ?? ''));
        i += 1;
      }
      blocks.push(
        <div key={`table-${k}`} className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr>
                {head.map((cell, c) => (
                  <th key={c} className="border border-border px-2 py-1 align-top">
                    {parseInline(cell, citations, `th-${k}-${c}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, r) => (
                <tr key={r}>
                  {row.map((cell, c) => (
                    <td key={c} className="border border-border px-2 py-1 align-top">
                      {parseInline(cell, citations, `td-${k}-${r}-${c}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      k += 1;
      continue;
    }
    const plain: string[] = [];
    while (i < lines.length && !FENCE.test(lines[i] ?? '') && !tableAt(lines, i)) {
      plain.push(lines[i] ?? '');
      i += 1;
    }
    blocks.push(
      <div key={`text-${k}`} className="whitespace-pre-wrap">
        {parseInline(plain.join('\n'), citations, `text-${k}`)}
      </div>,
    );
    k += 1;
  }
  return blocks;
}

/** 窄屏最多 85%，1280 起最多 72%。宽度随内容，长链接在气泡内折行。 */
export const userBubbleClass =
  'ml-auto w-fit min-w-0 max-w-[85%] xl:max-w-[72%] [overflow-wrap:anywhere] rounded bg-primary-soft px-4 py-2';

export const assistantBubbleClass =
  'min-w-0 max-w-[80%] [overflow-wrap:anywhere] rounded bg-muted px-4 py-2';

export function RichText({ content, citations }: { content: string; citations?: Citation[] }) {
  return (
    <div className="[overflow-wrap:anywhere] text-sm text-ink">
      {renderRich(content, citations)}
    </div>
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

function ThumbIcon({ down = false }: { down?: boolean }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={down ? 'rotate-180' : undefined}
    >
      <path d="M7 10v10H4a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1h3z" />
      <path d="M7 10l3.5-6.2A1.8 1.8 0 0 1 14 5.2V8h6.2a2 2 0 0 1 2 2.4l-.8 6.2A2 2 0 0 1 19.4 18H11" />
    </svg>
  );
}

function feedbackClass(kind: 'up' | 'down', pressed: boolean, locked: boolean): string {
  const base =
    'inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-pill border-2 p-0 transition-colors focus-visible:outline-none focus-visible:shadow-ring-focus disabled:pointer-events-none';
  if (locked) return cn(base, 'border-border bg-transparent text-fg-3');
  if (pressed && kind === 'up') {
    return cn(
      base,
      'border-transparent bg-green-soft text-green-deep hover:border-green-deep hover:brightness-95',
    );
  }
  if (pressed && kind === 'down') {
    return cn(
      base,
      'border-transparent bg-pink-soft text-pink-deep hover:border-pink-deep hover:brightness-95',
    );
  }
  return cn(base, 'border-border bg-transparent text-fg-2 hover:bg-muted hover:text-ink');
}

function FeedbackButton({
  kind,
  pressed,
  locked = false,
  onClick,
}: {
  kind: 'up' | 'down';
  pressed: boolean;
  locked?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      data-feedback={kind}
      aria-label={t(kind === 'up' ? 'qa.feedback_up' : 'qa.feedback_down')}
      aria-pressed={pressed}
      disabled={locked}
      onClick={() => {
        if (locked) return;
        onClick();
      }}
      className={feedbackClass(kind, pressed, locked)}
    >
      <ThumbIcon down={kind === 'down'} />
    </button>
  );
}

export function Bubbles({
  messages,
  live,
  busy,
  stopped = false,
  onRetry,
  onFeedback,
  onSave,
}: {
  messages: Message[];
  live: string;
  busy: boolean;
  /** 本轮是用户点了停止。刷新后改看本地记下的消息 id。 */
  stopped?: boolean;
  onRetry: (m: Message) => void;
  onFeedback: (m: Message, feedback: 'up' | 'down' | null) => void;
  onSave?: (m: Message) => void;
}) {
  const userStoppedIds = useUserStoppedIds(messages, stopped);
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
          <div className={m.role === 'user' ? userBubbleClass : assistantBubbleClass}>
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
                <ErrorText copyKey={breakCopyKey(m.status, !!(m.id && userStoppedIds.has(m.id)))} />
                <NoChargeNote />
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  className="min-h-11"
                  data-copy-key="common.retry"
                  onClick={() => onRetry(m)}
                >
                  {t('common.retry')}
                </Button>
              </div>
            )}
            {m.role === 'assistant' && m.status === 'ok' && (
              <div className="mt-2 flex flex-wrap gap-2">
                <FeedbackButton
                  kind="up"
                  pressed={m.feedback === 'up'}
                  onClick={() => onFeedback(m, m.feedback === 'up' ? null : 'up')}
                />
                <FeedbackButton
                  kind="down"
                  pressed={m.feedback === 'down'}
                  onClick={() => onFeedback(m, m.feedback === 'down' ? null : 'down')}
                />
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
          aria-live="polite"
          className="flex min-w-0 flex-wrap items-center gap-2 break-words text-xs text-fg-2"
        >
          <XiaojiPose pose="think" size={48} />
          <span className="inline-block h-2 w-2 rounded-full bg-blue" />
          <span className="inline-block h-2 w-2 rounded-full bg-pink" />
          <span className="inline-block h-2 w-2 rounded-full bg-orange" />
          <ElapsedLine />
          {live ? <span className="min-w-0">{live}</span> : null}
        </div>
      )}
      {busy && (
        <div className="flex gap-2" data-testid="feedback-pending">
          <FeedbackButton kind="up" pressed={false} locked onClick={() => undefined} />
          <FeedbackButton kind="down" pressed={false} locked onClick={() => undefined} />
        </div>
      )}
    </div>
  );
}

/** 布局视口底部被 visualViewport 挡住的像素（软键盘）。复原后为 0。 */
function keyboardOverlap(vv: VisualViewport): number {
  return Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
}

/** 对话与读书共用：订阅 visualViewport，把输入条抬到键盘上方。收起后位移为 0。 */
function useKeyboardLift<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useEffect(() => {
    const vv = window.visualViewport;
    const el = ref.current;
    if (!vv || !el) return;
    const apply = () => {
      const lift = keyboardOverlap(vv);
      // 内联 translate，jsdom 无布局时测试仍能从祖先样式读到余量。
      el.style.transform = lift > 0 ? `translateY(-${lift}px)` : '';
    };
    apply();
    vv.addEventListener('resize', apply);
    vv.addEventListener('scroll', apply);
    return () => {
      vv.removeEventListener('resize', apply);
      vv.removeEventListener('scroll', apply);
      el.style.transform = '';
    };
  }, []);
  return ref;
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
  const chromeRef = useKeyboardLift<HTMLFormElement>();
  const send = () => {
    if (disabled || busy || empty || over) return;
    onSubmit(value);
  };
  return (
    <form
      ref={chromeRef}
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
      className="flex w-full min-w-0 flex-col gap-2"
    >
      <div data-testid="composer-frame" className="relative min-w-0">
        <Textarea
          data-testid="composer"
          aria-label={placeholder}
          value={value}
          maxCount={max}
          disabled={disabled || busy}
          placeholder={placeholder}
          className="pr-24"
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            // 部分输入法确认键 isComposing 已是 false，keyCode 仍为 229。
            if (e.key !== 'Enter' || e.shiftKey) return;
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            e.preventDefault();
            send();
          }}
        />
        <div className="absolute right-2 top-2">
          {busy ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="min-h-11"
              data-copy-key="common.stop"
              onClick={onStop}
            >
              {t('common.stop')}
            </Button>
          ) : (
            <Button
              type="submit"
              size="sm"
              className="min-h-11"
              disabled={disabled || empty || over}
            >
              发送
            </Button>
          )}
        </div>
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
