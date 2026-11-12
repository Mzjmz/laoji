'use client';
/** P12 对话主区。/chat?q= 只预填输入框，不自动发送。 */
import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter, useSearchParams } from 'next/navigation';
import { Button } from '@/components/ui/Button';
import { Checkbox } from '@/components/ui/Checkbox';
import { DetailGate, detailPhase } from '@/components/ui/DetailStatus';
import { EmptyState } from '@/components/ui/EmptyState';
import { ErrorText } from '@/components/ui/ErrorText';
import { QuotaBadge } from '@/components/ui/QuotaBadge';
import { QUOTA_LABEL } from '@/lib/api/hooks';
import {
  CHAT_MAX,
  EXAMPLES,
  createConversation,
  deleteConversation,
  getConversation,
  hideConversation,
  listConversations,
  setFeedback,
  unhideConversation,
  updateConversation,
  type Message,
  type Scope,
} from '@/lib/chat/api';
import { ApiError, resolveError } from '@/lib/errors';
import { t } from '@/lib/i18n';
import { useSpaces } from '@/lib/knowledge/queries';
import { narrowPage, narrowSelect, touchTarget } from '@/lib/responsive';
import { track } from '@/lib/track';
import {
  Bubbles,
  Composer,
  Disclaimer,
  NoChargeNote,
  TurnFailure,
  useTurn,
  userContentBefore,
} from './turn';

function ChatMutationError({ error }: { error: unknown }) {
  if (error instanceof ApiError) return <ErrorText error={error} ctx="conversation" />;
  if (error) return <ErrorText copyKey="common.error" />;
  return null;
}

export function ChatThread() {
  const sp = useSearchParams();
  const router = useRouter();
  const id = sp.get('c') ?? '';
  const qc = useQueryClient();
  const spaces = useSpaces();
  const list = useQuery({
    queryKey: ['conversations', 'chat', ''],
    queryFn: () => listConversations('chat'),
  });
  const detail = useQuery({
    queryKey: ['conversation', id],
    queryFn: () => getConversation(id),
    enabled: !!id,
  });
  const [text, setText] = useState(() => sp.get('q') ?? '');
  const textRef = useRef(text);
  textRef.current = text;
  // 非重试发送立刻清空，并记下原文。失败不写回输入框。retryOf 不碰输入框。
  // 创建会话失败会撤掉乐观气泡，那种才 restoreDraft（#964）。
  const pendingDraft = useRef<string | null>(null);
  const [pending, setPending] = useState<{ content: string; failed: boolean } | null>(null);
  const born = useRef<string | null>(null);
  const gen = useRef(0);
  const flying = useRef(false);
  const [creating, setCreating] = useState(false);
  const idRef = useRef(id);
  idRef.current = id;
  const [useKb, setUseKb] = useState(false);
  const [spaceId, setSpaceId] = useState('');
  const [mutError, setMutError] = useState<unknown>(null);
  useEffect(() => {
    if (detail.data) setUseKb(!!detail.data.use_kb);
  }, [detail.data]);
  const settle = (convId: string) =>
    Promise.all([
      qc.invalidateQueries({ queryKey: ['conversation', convId] }),
      qc.invalidateQueries({ queryKey: ['conversations', 'chat'] }),
    ]);
  const turn = useTurn(settle);
  const restoreDraft = () => {
    if (pendingDraft.current === null) return;
    const draft = pendingDraft.current;
    pendingDraft.current = null;
    setText((cur) => (cur.length === 0 ? draft : cur));
  };
  useEffect(() => {
    if (pendingDraft.current === null) return;
    // 失败也不把原文写回。气泡留在对话区，框保持发送时清掉的空。
    if (turn.err) {
      pendingDraft.current = null;
      return;
    }
    if (turn.busy) return;
    const draft = pendingDraft.current;
    pendingDraft.current = null;
    // 发送时已清空。这里只清掉仍停在原文上的框，不覆盖发送后新打的字。
    setText((cur) => (cur === draft ? '' : cur));
  }, [turn.busy, turn.err]);
  const persisted =
    !!pending &&
    !!detail.data?.messages?.some((m) => m.role === 'user' && m.content === pending.content);
  useEffect(() => {
    if (flying.current || !pending || turn.busy) return;
    if (persisted) {
      if (born.current) unhideConversation(born.current);
      born.current = null;
      setPending(null);
      return;
    }
    // 没落库则标失败。停止、超时、裸网关、普通 turn.err 都先落到失败态。
    if ((turn.inline || turn.err || turn.stopped) && !pending.failed) {
      setPending({ ...pending, failed: true });
      return;
    }
    const convId = born.current;
    // JSON 500 等普通 turn.err 与 inline、stopped 同一条 hide/delete。
    // 熔断的重试还发往这条会话，不删。非本次新建，或库里已有标题/消息，也不删。
    const plainErr = !!turn.err && turn.err.code !== 'AI_CIRCUIT_OPEN';
    if (!pending.failed || !(turn.inline || turn.stopped || plainErr) || !convId) return;
    const stamp = gen.current;
    hideConversation(convId);
    void (async () => {
      let drop = true;
      try {
        const row = await getConversation(convId);
        drop = !row.title && (row.messages?.length ?? 0) === 0;
      } catch {
        drop = true;
      }
      if (stamp !== gen.current) return;
      if (!drop) {
        unhideConversation(convId);
        return;
      }
      await deleteConversation(convId).catch(() => undefined);
      await qc.invalidateQueries({ queryKey: ['conversations', 'chat'] });
      if (idRef.current === convId) router.replace('/chat');
    })();
  }, [turn.busy, turn.inline, turn.err, turn.stopped, pending, persisted, qc, router]);
  const kbOn = useKb;
  const scopeId = spaceId || detail.data?.space_scope?.space_id || spaces.data?.[0]?.id || '';
  // Request still omits unused Scope keys. Schema requires all three; fill is a follow-up.
  const scope = (): Scope => ({ mode: 'space', space_id: scopeId || undefined }) as Scope;

  const submit = async (content: string, retryOf?: string, reuse?: boolean) => {
    if (flying.current) return;
    setMutError(null);
    gen.current += 1;
    flying.current = true;
    setCreating(true);
    if (!retryOf) {
      pendingDraft.current = textRef.current;
      setText('');
      setPending((prev) =>
        reuse && prev?.content === content
          ? { ...prev, failed: false }
          : { content, failed: false },
      );
    }
    let convId = id;
    let sent = false;
    try {
      if (reuse && convId) {
        try {
          await getConversation(convId);
        } catch {
          convId = '';
        }
      }
      if (!convId) {
        try {
          const c = await createConversation({
            type: 'chat',
            use_kb: kbOn,
            space_scope: kbOn ? scope() : undefined,
          });
          convId = c.id!;
          born.current = convId;
          router.replace(`/chat?c=${convId}`);
        } catch (e) {
          setPending(null);
          setMutError(e);
          restoreDraft();
          return;
        }
      }
      turn.send(convId, content, retryOf);
      sent = true;
    } catch {
      setPending((prev) => (prev ? { ...prev, failed: true } : prev));
      if (!sent) restoreDraft();
    } finally {
      flying.current = false;
      setCreating(false);
    }
  };

  const toggle = async (next: boolean) => {
    setMutError(null);
    setUseKb(next);
    if (!id) return;
    try {
      await updateConversation(id, { use_kb: next, space_scope: next ? scope() : undefined });
      await qc.invalidateQueries({ queryKey: ['conversation', id] });
    } catch (e) {
      setUseKb(!!detail.data?.use_kb);
      setMutError(e);
    }
  };
  const pickSpace = async (next: string) => {
    setMutError(null);
    setSpaceId(next);
    if (!id) return;
    try {
      await updateConversation(id, {
        use_kb: true,
        space_scope: { mode: 'space', space_id: next } as Scope,
      });
      await qc.invalidateQueries({ queryKey: ['conversation', id] });
    } catch (e) {
      setSpaceId(detail.data?.space_scope?.space_id ?? '');
      setMutError(e);
    }
  };

  const empty = list.isSuccess && (list.data.items?.length ?? 0) === 0 && !id && !pending;
  const messages = detail.data?.messages ?? [];
  const phase = detailPhase(id, detail);
  const showPending = !!pending && !persisted;
  // 超时和裸网关只在这一处出红字，不再 toast。文案走生成映射。
  const inlineErr = turn.inline ? resolveError(turn.inline, 'qa') : null;

  return (
    <div data-page="P12" className={`flex min-h-full flex-col gap-4 ${narrowPage}`}>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="min-w-0 break-words text-base text-ink">
          {phase === 'ready' ? detail.data?.title || '对话' : ''}
        </h1>
        <Checkbox
          className={touchTarget}
          label="引用知识库"
          checked={kbOn}
          onChange={(e) => void toggle(e.target.checked)}
        />
      </header>
      {kbOn && (
        <select
          aria-label="范围"
          className={`h-11 rounded border border-border bg-card px-4 text-sm text-ink sm:max-w-xs ${narrowSelect}`}
          value={scopeId}
          onChange={(e) => void pickSpace(e.target.value)}
        >
          {(spaces.data ?? []).map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      )}
      <ChatMutationError error={mutError} />
      {empty ? (
        <div data-cell="S20">
          <EmptyState
            pose="wave"
            title="想聊点什么？"
            action={
              <Button
                type="button"
                onClick={() => {
                  setMutError(null);
                  void createConversation({ type: 'chat', use_kb: kbOn })
                    .then(async (c) => {
                      await qc.invalidateQueries({ queryKey: ['conversations', 'chat'] });
                      router.replace(`/chat?c=${c.id}`);
                    })
                    .catch((e: unknown) => setMutError(e));
                }}
              >
                新建对话
              </Button>
            }
          />
          <div className="flex flex-col items-center gap-2">
            {EXAMPLES.map((key) => {
              const label = t(key);
              return (
                <Button
                  key={key}
                  type="button"
                  variant="secondary"
                  data-copy-key={key}
                  className="h-auto min-h-11 w-full max-w-full whitespace-normal text-center"
                  onClick={() => void submit(label)}
                >
                  {label}
                </Button>
              );
            })}
          </div>
        </div>
      ) : phase !== 'ready' && !showPending ? (
        <DetailGate
          phase={phase}
          onRetry={() => void detail.refetch()}
          href="/chat"
          pendingId="chat-detail-pending"
          failedId="chat-detail-failed"
        />
      ) : (
        <Bubbles
          messages={messages}
          live={turn.live}
          busy={turn.busy}
          onRetry={(m) => {
            const content = userContentBefore(messages, m.id!);
            if (content) void submit(content, m.id);
          }}
          onFeedback={(m: Message, feedback) => {
            // 取消（null）和 PUT 失败都不上报。聊天没有岗位卡，job_card_id 恒为 null。
            void setFeedback(m.id!, feedback).then(
              () => {
                if (feedback !== null) {
                  track('qa_feedback', {
                    value: feedback,
                    answer_id: m.id,
                    job_card_id: null,
                  });
                }
                return qc.invalidateQueries({ queryKey: ['conversation', id] });
              },
              () => undefined,
            );
          }}
        />
      )}
      {showPending && pending && (
        <article
          data-role="user"
          data-pending="user"
          data-status={pending.failed ? 'failed' : 'pending'}
          className="ml-auto max-w-full break-words rounded bg-primary-soft px-4 py-2"
        >
          <p data-pending="user" className="break-words text-sm text-ink">
            {pending.content}
          </p>
          {pending.failed && !turn.err && (
            <div className="mt-2 flex flex-col items-start gap-2">
              {inlineErr && (
                <p role="alert" data-copy-key={inlineErr.key} className="text-xs text-pink-deep">
                  {inlineErr.text}
                </p>
              )}
              <NoChargeNote />
              <Button
                type="button"
                size="sm"
                variant="secondary"
                className="min-h-11"
                onClick={() => void submit(pending.content, undefined, true)}
              >
                重试
              </Button>
            </div>
          )}
        </article>
      )}
      {turn.exhausted && turn.err?.code !== 'QUOTA_EXCEEDED' && (
        <ErrorText copyKey="quota.exhausted" vars={{ 功能: QUOTA_LABEL.qa_daily }} />
      )}
      <TurnFailure err={turn.err} messages={messages} onRetry={(retryOf) => turn.retry(retryOf)} />
      <Disclaimer />
      <div data-testid="p12-input-row" className="flex min-w-0 flex-wrap items-end gap-2">
        <div className="min-w-0 flex-1">
          <Composer
            value={text}
            onChange={setText}
            onSubmit={(v) => void submit(v)}
            max={CHAT_MAX}
            disabled={turn.exhausted || creating}
            busy={turn.busy}
            onStop={turn.stop}
            placeholder="继续说…"
          />
        </div>
        <QuotaBadge
          quotaKey="qa_daily"
          className="min-w-0 max-w-full flex-wrap whitespace-normal break-words"
        />
      </div>
    </div>
  );
}
