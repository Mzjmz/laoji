'use client';
/**
 * P13 读书会话。宽屏把 PPT 四步面板放进外壳右栏，窄屏放进 NarrowFold。
 */
import { useId, useState, type ReactNode } from 'react';
import dynamic from 'next/dynamic';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter, useSearchParams } from 'next/navigation';
import { AppShell } from '@/components/shell/AppShell';
import {
  NarrowFold,
  SHELL_SECONDARY_MIN,
  narrowPage,
  touchTarget,
  useMinWidth,
} from '@/lib/responsive';
import { Button } from '@/components/ui/Button';
import { DetailGate, detailPhase } from '@/components/ui/DetailStatus';
import { Dialog } from '@/components/ui/Dialog';
import { EmptyState } from '@/components/ui/EmptyState';
import { ErrorText } from '@/components/ui/ErrorText';
import { Input, Textarea } from '@/components/ui/Input';
import { useToast } from '@/components/ui/Toast';
import { ConvList } from '@/app/chat/_components/ConvList';
import {
  Bubbles,
  Composer,
  Disclaimer,
  ScopeCard,
  TurnFailure,
  useTurn,
  userContentBefore,
} from '@/app/chat/_components/turn';
import { QUOTA_LABEL } from '@/lib/api/hooks';
import { ApiError } from '@/lib/errors';
import { t } from '@/lib/i18n';
import {
  BOOK_MAX,
  NOTE_MAX,
  createConversation,
  getConversation,
  listConversations,
  setFeedback,
} from '@/lib/chat/api';
import { confirmOrganize, uploadFile, type OrganizeResult } from '@/lib/knowledge/api';
import { runOrganize } from '@/lib/knowledge/organize';
import { readingTargetName, resolveReadingTarget } from '@/lib/knowledge/reading-target';

/** 首屏不打进 PPT 包。点「制作 PPT」后才加载，加载中用附录 F common.loading。 */
function PptPanelLoading() {
  return (
    <p data-copy-key="common.loading" className="text-sm text-fg-3">
      {t('common.loading')}
    </p>
  );
}

const PptPanel = dynamic<{ conversationId: string; bookTitle?: string }>(
  () => import('@/components/ppt/PptPanel').then((mod) => mod.PptPanel),
  { ssr: false, loading: PptPanelLoading },
);

/** 读书 PPT 右栏从 1600 起并排。232 + 280 + 320 + 720 + 左右各 24。不改全局 SHELL_ASIDE_MIN。 */
export const READING_PPT_ASIDE_MIN = 1600;

/**
 * 低于 1600 时「制作 PPT」收成内容列上方的 40px 折叠栏（reading-ppt-1280）。
 * NarrowFold 的 drawer 是整页抽屉，对不上这条栏；responsive.tsx 本单不改。
 */
function PptFold({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  return (
    <section
      data-testid="narrow-ppt"
      data-narrow-fold="1"
      className="w-full min-w-0 shrink-0 overflow-x-hidden"
    >
      <button
        type="button"
        className="flex h-10 w-full items-center justify-between rounded-card bg-card px-4 text-sm font-bold text-ink shadow-card"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((value) => !value)}
      >
        制作 PPT
        <svg
          width="16"
          height="16"
          viewBox="0 0 16 16"
          fill="none"
          aria-hidden="true"
          className={open ? 'rotate-90' : undefined}
        >
          <path d="M6 3l5 5-5 5" fill="currentColor" />
        </svg>
      </button>
      {/* 区域常驻，收起时 hidden。子节点仍只在展开时挂载，点了才加载 PPT。 */}
      <div id={panelId} className="min-w-0" hidden={!open}>
        {open ? children : null}
      </div>
    </section>
  );
}

function OrganizeFault({ fault }: { fault: ApiError | 'other' | null }) {
  if (fault === 'other') return <ErrorText copyKey="common.error" />;
  return <ErrorText error={fault} ctx="organize" />;
}

export function ReadingScreen() {
  const router = useRouter();
  const id = useSearchParams().get('c') ?? '';
  const qc = useQueryClient();
  const list = useQuery({
    queryKey: ['conversations', 'reading', ''],
    queryFn: () => listConversations('reading'),
  });
  const detail = useQuery({
    queryKey: ['conversation', id],
    queryFn: () => getConversation(id),
    enabled: !!id,
  });
  const [open, setOpen] = useState(false);
  const [book, setBook] = useState('');
  const [author, setAuthor] = useState('');
  const [notes, setNotes] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [bookErr, setBookErr] = useState('');
  const [bookCopyKey, setBookCopyKey] = useState('');
  const [authorErr, setAuthorErr] = useState('');
  const [authorCopyKey, setAuthorCopyKey] = useState('');
  const bookErrId = useId();
  const authorErrId = useId();
  const [apiErr, setApiErr] = useState<ApiError | null>(null);
  const [createOther, setCreateOther] = useState(false);
  const [text, setText] = useState('');
  const [org, setOrg] = useState<OrganizeResult | null>(null);
  const [ppt, setPpt] = useState<Record<string, unknown> | null>(null);
  const [fault, setFault] = useState<ApiError | 'other' | null>(null);
  const toast = useToast();
  const noteFault = (e: unknown) => setFault(e instanceof ApiError ? e : 'other');
  const turn = useTurn((convId) =>
    Promise.all([
      qc.invalidateQueries({ queryKey: ['conversation', convId] }),
      qc.invalidateQueries({ queryKey: ['conversations', 'reading'] }),
    ]),
  );

  const create = async () => {
    const title = book.trim();
    setBookErr('');
    setBookCopyKey('');
    setAuthorErr('');
    setAuthorCopyKey('');
    setApiErr(null);
    setCreateOther(false);
    if (!title) return setBookErr('书名不能为空');
    if (Array.from(title).length > BOOK_MAX) {
      setBookCopyKey('conversation.book_title_too_long');
      return setBookErr(t('conversation.book_title_too_long'));
    }
    if (Array.from(author).length > BOOK_MAX) {
      setAuthorCopyKey('conversation.book_author_too_long');
      return setAuthorErr(t('conversation.book_author_too_long'));
    }
    if (Array.from(notes).length > NOTE_MAX) return;
    try {
      let content = notes.trim();
      let fileIds: string[] | undefined;
      if (file) {
        const up = await uploadFile(file, 'reading');
        fileIds = up.id ? [up.id] : undefined;
        if (!content) content = `（附件）${file.name}`;
      }
      const c = await createConversation({
        type: 'reading',
        book_title: title,
        book_author: author.trim() || undefined,
      });
      setOpen(false);
      setBook('');
      setAuthor('');
      setNotes('');
      setFile(null);
      await qc.invalidateQueries({ queryKey: ['conversations', 'reading'] });
      router.replace(`/reading?c=${c.id}`);
      if (content) turn.send(c.id!, content, undefined, fileIds);
    } catch (e) {
      // 断网和 TypeError 不是 ApiError。对话框留着，书名、笔记、附件只在成功后清。
      if (e instanceof ApiError) setApiErr(e);
      else setCreateOther(true);
    }
  };

  const messages = detail.data?.messages ?? [];
  const empty = list.isSuccess && (list.data.items?.length ?? 0) === 0 && !id;
  const phase = detailPhase(id, detail);
  const dup = org?.hint?.match(/(\d+)/);
  const inShell = useMinWidth(SHELL_SECONDARY_MIN);
  const asideWide = useMinWidth(READING_PPT_ASIDE_MIN);
  const [pptOpen, setPptOpen] = useState(false);
  const pptPanel =
    pptOpen && id ? (
      <PptPanel key={id} conversationId={id} bookTitle={detail.data?.book_title ?? ''} />
    ) : null;
  const conv = (
    <ConvList type="reading" createLabel="+ 新建读书会话" onCreate={() => setOpen(true)} />
  );

  return (
    <AppShell
      showAccount={false}
      title="读书"
      quotaKeys={pptOpen ? ['qa_daily', 'ppt_daily'] : ['qa_daily']}
      secondarySize="chat"
      secondary={inShell ? conv : undefined}
      aside={asideWide ? (pptPanel ?? undefined) : undefined}
    >
      <div
        data-page="P13"
        className={`flex min-h-0 flex-col gap-4 ${narrowPage}`}
        style={{ minHeight: 'calc(100vh - var(--shell-header-height) - 2rem)' }}
      >
        {!inShell && (
          <NarrowFold title="读书会话" testId="narrow-reading" variant="drawer">
            {conv}
          </NarrowFold>
        )}
        {!asideWide && pptPanel ? <PptFold>{pptPanel}</PptFold> : null}
        {empty ? (
          <div data-cell="S32">
            {/* 窄屏列表在抽屉里。收起后主区沿用列表上的新建文案，宽屏仍是「新建读书会话」。 */}
            <EmptyState
              pose="empty"
              copyKey="reading.empty"
              title={t('reading.empty')}
              action={
                <Button type="button" className="w-full max-w-full" onClick={() => setOpen(true)}>
                  {inShell ? '新建读书会话' : '+ 新建读书会话'}
                </Button>
              }
            />
          </div>
        ) : phase !== 'ready' ? (
          <DetailGate
            phase={phase}
            onRetry={() => void detail.refetch()}
            href="/reading"
            pendingId="reading-detail-pending"
            failedId="reading-detail-failed"
          />
        ) : (
          <div
            data-testid="reading-col"
            className="mx-auto flex min-h-0 w-full min-w-0 max-w-full flex-1 flex-col gap-4 rounded-card bg-card px-6 py-4 shadow-card [width:var(--chat-col)]"
          >
            <header className="flex shrink-0 flex-wrap items-center justify-between gap-2">
              <h1 className="min-w-0 break-words text-base text-ink">
                {detail.data?.book_title ? `《${detail.data.book_title}》` : '读书'}
              </h1>
              <div className="flex shrink-0 flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  className={touchTarget}
                  disabled={!id}
                  onClick={() => {
                    if (!id) return;
                    setFault(null);
                    void runOrganize({ source: { conversation_id: id } })
                      .then(setOrg)
                      .catch(noteFault);
                  }}
                >
                  存入知识库
                </Button>
                <Button
                  type="button"
                  size="sm"
                  className={touchTarget}
                  disabled={!id}
                  onClick={() => {
                    setPpt({
                      book_title: detail.data?.book_title,
                      pages: 12,
                      purpose: '读书笔记',
                      confirmed: false,
                    });
                    setPptOpen(true);
                  }}
                >
                  制作 PPT
                </Button>
              </div>
            </header>
            <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-4">
              {!org && <OrganizeFault fault={fault} />}
              {ppt && <ScopeCard payload={ppt} />}
              <Bubbles
                messages={messages}
                live={turn.live}
                busy={turn.busy}
                stopped={turn.stopped}
                onRetry={(m) => {
                  const content = userContentBefore(messages, m.id!);
                  if (content && id) turn.send(id, content, m.id);
                }}
                onFeedback={(m, feedback) => {
                  void setFeedback(m.id!, feedback).then(() =>
                    qc.invalidateQueries({ queryKey: ['conversation', id] }),
                  );
                }}
              />
              {turn.exhausted && turn.err?.code !== 'QUOTA_EXCEEDED' && (
                <ErrorText copyKey="quota.exhausted" vars={{ 功能: QUOTA_LABEL.qa_daily }} />
              )}
              <TurnFailure
                err={turn.err}
                messages={messages}
                onRetry={(retryOf) => turn.retry(retryOf)}
              />
            </div>
            <div className="mt-auto flex shrink-0 flex-col gap-4">
              <Disclaimer />
              <Composer
                value={text}
                onChange={setText}
                onSubmit={(v) => {
                  if (!id) return;
                  setText('');
                  turn.send(id, v);
                }}
                max={NOTE_MAX}
                disabled={turn.exhausted || !id}
                busy={turn.busy}
                onStop={turn.stop}
                placeholder="说说你的想法…"
              />
            </div>
          </div>
        )}
      </div>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title="新建读书会话"
        footer={
          <>
            <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
              取消
            </Button>
            <Button
              type="button"
              disabled={Array.from(notes).length > NOTE_MAX}
              onClick={() => void create()}
            >
              创建
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <Input
            aria-label="书名"
            aria-invalid={!!bookErr || undefined}
            aria-describedby={bookErr ? bookErrId : undefined}
            placeholder="书名"
            value={book}
            onChange={(e) => setBook(e.target.value)}
          />
          {bookErr && (
            <p
              id={bookErrId}
              role="alert"
              data-field="book_title"
              data-copy-key={bookCopyKey || undefined}
              className="text-xs text-pink-deep"
            >
              {bookErr}
            </p>
          )}
          <Input
            aria-label="作者"
            aria-invalid={!!authorErr || undefined}
            aria-describedby={authorErr ? authorErrId : undefined}
            placeholder="作者（可选）"
            value={author}
            onChange={(e) => setAuthor(e.target.value)}
          />
          {authorErr && (
            <p
              id={authorErrId}
              role="alert"
              data-field="book_author"
              data-copy-key={authorCopyKey || undefined}
              className="text-xs text-pink-deep"
            >
              {authorErr}
            </p>
          )}
          <Textarea
            aria-label="笔记"
            placeholder="笔记、摘录或想法"
            value={notes}
            maxCount={NOTE_MAX}
            onChange={(e) => setNotes(e.target.value)}
          />
          <input
            aria-label="笔记文件"
            type="file"
            accept=".md,.txt,.pdf"
            className="block max-w-full text-xs text-fg-2"
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
          />
          {apiErr && <ErrorText error={apiErr} />}
          {createOther && <ErrorText copyKey="common.error" />}
        </div>
      </Dialog>
      <Dialog
        open={!!org}
        onClose={() => {
          setOrg(null);
          setFault(null);
        }}
        title="存入知识库"
        footer={
          <>
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                setOrg(null);
                setFault(null);
              }}
            >
              取消
            </Button>
            <Button
              type="button"
              onClick={() => {
                const bookTitle = detail.data?.book_title;
                const sessionTitle = detail.data?.title;
                setFault(null);
                void resolveReadingTarget(bookTitle, sessionTitle)
                  .then((target) =>
                    confirmOrganize(org!.task_id!, {
                      items: (org!.items ?? []).map((it) => ({
                        ...it,
                        space_id: target.space_id,
                        category_id: target.category_id,
                      })),
                    }).then(async (saved) => {
                      toast(
                        t('reading.kb_saved', {
                          书名: readingTargetName(bookTitle, sessionTitle),
                          n: saved.length,
                        }),
                        'reading.kb_saved',
                      );
                      // kqk.categories 是 ['spaces', spaceId, 'categories']。按键里的 categories 失效。
                      await Promise.all([
                        qc.invalidateQueries({ queryKey: ['spaces'] }),
                        qc.invalidateQueries({
                          predicate: (q) => q.queryKey.includes('categories'),
                        }),
                        qc.invalidateQueries({ queryKey: ['entries'] }),
                      ]);
                      setOrg(null);
                    }),
                  )
                  .catch(noteFault);
              }}
            >
              确认
            </Button>
          </>
        }
      >
        <OrganizeFault fault={fault} />
        {dup && (
          <p data-copy-key="reading.kb_dup" className="mb-2 text-xs text-fg-2">
            {t('reading.kb_dup', { n: dup[1]! })}
          </p>
        )}
        <ul className="flex flex-col gap-1">
          {(org?.items ?? []).map((it) => (
            <li key={it.title} className="text-sm text-ink">
              {it.title}
            </li>
          ))}
        </ul>
      </Dialog>
    </AppShell>
  );
}
