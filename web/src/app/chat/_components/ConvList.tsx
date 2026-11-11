'use client';
/** 会话栏：搜索、今天 / 更早、重命名、删除。对话和读书共用。S29 加载中骨架 / 加载失败重试。 */
import { useEffect, useState, useSyncExternalStore } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter, useSearchParams } from 'next/navigation';
import { LoadFailed } from '@/app/knowledge/_components/LoadFailed';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { ErrorText } from '@/components/ui/ErrorText';
import { Input } from '@/components/ui/Input';
import { Skeleton } from '@/components/ui/Skeleton';
import {
  deleteConversation,
  groupByDay,
  hiddenConversationIds,
  listConversations,
  RENAME_TITLE_MAX,
  serverHiddenConversationIds,
  subscribeHidden,
  unhideConversation,
  updateConversation,
  type Conversation,
  type ConvType,
} from '@/lib/chat/api';
import { ApiError } from '@/lib/errors';
import { t } from '@/lib/i18n';
import { touchTarget } from '@/lib/responsive';

const rootOf = (type: ConvType) => (type === 'reading' ? '/reading' : '/chat');

function hasTitle(c: Conversation, cached?: Conversation) {
  return !!(c.title || c.book_title || cached?.title || cached?.book_title);
}

/** 列表行自己的标题优先。详情缓存里已有标题时，不要先落到「未命名」。 */
function shownTitle(c: Conversation, cached?: Conversation): string {
  if (c.title) return c.title;
  if (c.book_title) return c.book_title;
  if (cached?.title) return cached.title;
  if (cached?.book_title) return cached.book_title;
  return '未命名';
}

function ConvMutationError({ error }: { error: unknown }) {
  if (error instanceof ApiError) {
    return <ErrorText className="mt-2" error={error} ctx="conversation" />;
  }
  if (error) return <ErrorText className="mt-2" copyKey="common.error" />;
  return null;
}

/** 列表顺序是界面顺序（今天，然后更早）。删掉当前条后，打开紧挨在后面的一条；没有就打开前面一条。 */
function neighborAfterDelete(ordered: Conversation[], id: string): string | undefined {
  const idx = ordered.findIndex((c) => c.id === id);
  if (idx < 0) return undefined;
  const rest = ordered.filter((c) => c.id !== id);
  return rest[idx]?.id ?? rest[idx - 1]?.id;
}

export function ConvList({
  type,
  createLabel,
  onCreate,
}: {
  type: ConvType;
  createLabel: string;
  onCreate: () => void;
}) {
  const router = useRouter();
  const current = useSearchParams().get('c') ?? '';
  const qc = useQueryClient();
  const [q, setQ] = useState('');
  const [menu, setMenu] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; title: string } | null>(null);
  const [renameError, setRenameError] = useState<unknown>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [removeError, setRemoveError] = useState<unknown>(null);
  const list = useQuery({
    queryKey: ['conversations', type, q],
    queryFn: () => listConversations(type, q),
  });
  // 隐藏集在渲染时读取。空 Set 再等 effect 补上的话，刷新会先闪一帧「未命名」。
  // 快照保持 useSyncExternalStore。有标题后取消隐藏，不退回 useState。
  const hidden = useSyncExternalStore(
    subscribeHidden,
    hiddenConversationIds,
    serverHiddenConversationIds,
  );
  const rows = list.data?.items;
  const cachedOf = (c: Conversation) =>
    c.id ? qc.getQueryData<Conversation>(['conversation', c.id]) : undefined;
  const items = (rows ?? []).filter((c) => !c.id || !hidden.has(c.id) || hasTitle(c, cachedOf(c)));
  useEffect(() => {
    if (!rows) return;
    for (const c of rows) {
      if (!c.id || !hidden.has(c.id)) continue;
      if (hasTitle(c, qc.getQueryData<Conversation>(['conversation', c.id])))
        unhideConversation(c.id);
    }
  }, [rows, hidden, qc]);
  const groups = groupByDay(items);
  const refresh = () => qc.invalidateQueries({ queryKey: ['conversations', type] });
  const open = (id: string) => router.push(`${rootOf(type)}?c=${id}`);

  const closeRename = () => {
    setRenaming(null);
    setRenameError(null);
  };
  const rename = async () => {
    if (!renaming) return;
    const title = renaming.title.trim();
    if (!title || Array.from(title).length > RENAME_TITLE_MAX) {
      closeRename();
      return;
    }
    try {
      await updateConversation(renaming.id, { title });
    } catch (e) {
      setRenameError(e);
      return;
    }
    closeRename();
    await refresh();
  };
  const remove = async () => {
    if (!deleting) return;
    const id = deleting;
    const ordered = [...groups.today, ...groups.earlier];
    try {
      await deleteConversation(id);
    } catch (e) {
      setRemoveError(e);
      return;
    }
    if (current === id) {
      const neighbor = neighborAfterDelete(ordered, id);
      router.push(neighbor ? `${rootOf(type)}?c=${neighbor}` : rootOf(type));
    }
    setDeleting(null);
    setRemoveError(null);
    await refresh();
  };

  const row = (c: Conversation) => (
    <li key={c.id} className="flex flex-col gap-1">
      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={() => c.id && open(c.id)}
          aria-current={c.id === current ? 'true' : undefined}
          className={
            c.id === current
              ? 'min-h-11 min-w-0 flex-1 truncate rounded bg-primary-soft px-2 py-1 text-left text-sm text-primary-deep'
              : 'min-h-11 min-w-0 flex-1 truncate rounded px-2 py-1 text-left text-sm text-ink'
          }
        >
          {shownTitle(c, c.id ? qc.getQueryData<Conversation>(['conversation', c.id]) : undefined)}
        </button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className={touchTarget}
          aria-label="会话菜单"
          onClick={() => setMenu(menu === c.id ? null : (c.id ?? null))}
        >
          ···
        </Button>
      </div>
      {menu === c.id && (
        <div className="flex flex-wrap gap-1 px-2">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className={touchTarget}
            onClick={() => {
              setRenameError(null);
              setRenaming({ id: c.id!, title: c.title || '' });
              setMenu(null);
            }}
          >
            重命名
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className={touchTarget}
            onClick={() => {
              setRemoveError(null);
              setDeleting(c.id!);
              setMenu(null);
            }}
          >
            删除
          </Button>
        </div>
      )}
    </li>
  );

  return (
    <div
      className="flex w-full min-w-0 flex-col gap-4 overflow-x-hidden p-4"
      data-testid="conv-list"
    >
      <Button type="button" size="sm" className={`w-full ${touchTarget}`} onClick={onCreate}>
        {createLabel}
      </Button>
      <Input
        aria-label="搜索会话"
        placeholder="搜索会话"
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      {list.isPending ? (
        <div
          data-testid="conv-list-skeleton"
          data-cell="S29"
          aria-busy="true"
          className="flex flex-col gap-2"
        >
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-11" />
          ))}
          <span
            role="status"
            aria-label={t('common.loading')}
            data-copy-key="common.loading"
            className="text-sm text-fg-3"
          >
            {t('common.loading')}
          </span>
        </div>
      ) : list.isError ? (
        <LoadFailed testId="conv-list-failed" onRetry={() => void list.refetch()} />
      ) : (
        <>
          {list.isSuccess && items.length === 0 && q && (
            <p className="text-xs text-fg-3">没有匹配的会话</p>
          )}
          {list.isSuccess && items.length === 0 && !q && type === 'reading' && (
            <p data-copy-key="reading.empty" className="text-sm text-fg-2">
              {t('reading.empty')}
            </p>
          )}
          {(['today', 'earlier'] as const).map((key) =>
            groups[key].length ? (
              <section key={key}>
                <h2 className="mb-1 text-xs text-fg-3">{key === 'today' ? '今天' : '更早'}</h2>
                <ul className="flex flex-col gap-1">{groups[key].map(row)}</ul>
              </section>
            ) : null,
          )}
        </>
      )}
      <Dialog
        open={!!renaming}
        onClose={closeRename}
        title="重命名"
        footer={
          <>
            <Button type="button" variant="secondary" onClick={closeRename}>
              取消
            </Button>
            <Button type="button" onClick={() => void rename()}>
              保存
            </Button>
          </>
        }
      >
        <Input
          aria-label="会话标题"
          value={renaming?.title ?? ''}
          onChange={(e) => renaming && setRenaming({ ...renaming, title: e.target.value })}
        />
        <ConvMutationError error={renameError} />
      </Dialog>
      <Dialog
        open={!!deleting}
        onClose={() => {
          setDeleting(null);
          setRemoveError(null);
        }}
        title="删除会话？"
        footer={
          <>
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                setDeleting(null);
                setRemoveError(null);
              }}
            >
              取消
            </Button>
            <Button type="button" onClick={() => void remove()}>
              删除
            </Button>
          </>
        }
      >
        <p className="text-sm text-fg-2">删除后这份会话不再出现在列表里。</p>
        <ConvMutationError error={removeError} />
      </Dialog>
    </div>
  );
}
