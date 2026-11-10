'use client';
/** P08 问老己：知识库右栏。范围、流式引用、无依据、中断重试、赞踩、存为条目。 */
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { ErrorText } from '@/components/ui/ErrorText';
import { QuotaBadge } from '@/components/ui/QuotaBadge';
import { XiaojiMini } from '@/components/ui/Xiaoji';
import { QUOTA_LABEL } from '@/lib/api/hooks';
import {
  CHAT_MAX,
  createConversation,
  getConversation,
  listConversations,
  setFeedback,
  updateConversation,
  type Message,
  type Scope,
} from '@/lib/chat/api';
import { ApiError } from '@/lib/errors';
import { confirmOrganize, type EntryInput, type OrganizeResult } from '@/lib/knowledge/api';
import { runOrganize } from '@/lib/knowledge/organize';
import { organizeErrorKey } from '@/lib/knowledge/organize-errors';
import { useCategories, useSpaces } from '@/lib/knowledge/queries';
import { narrowPage, narrowSelect } from '@/lib/responsive';
import { useKbSelection } from './use-kb-selection';
import {
  Bubbles,
  Composer,
  Disclaimer,
  TurnFailure,
  useTurn,
  userContentBefore,
} from '@/app/chat/_components/turn';

const selectCls = `h-11 rounded border border-border bg-card px-4 text-sm text-ink ${narrowSelect}`;

/** 创建/更新会话失败：ApiError 走对照表，断网等其余错误用 common.error。 */
function AskMutationError({ error }: { error: unknown }) {
  if (error instanceof ApiError) return <ErrorText error={error} />;
  if (error) return <ErrorText copyKey="common.error" />;
  return null;
}

export function AskPanel() {
  const qc = useQueryClient();
  const spaces = useSpaces();
  const { spaceId: current } = useKbSelection(spaces.data);
  const [mode, setMode] = useState<Scope['mode']>('space');
  const [cat, setCat] = useState('');
  const cats = useCategories(mode === 'categories' ? current : undefined);
  const defaultSpaceId = mode === 'all' ? (spaces.data?.[0]?.id ?? '') : (current ?? '');
  const [saveSpaceId, setSaveSpaceId] = useState('');
  const [saveCategoryId, setSaveCategoryId] = useState('');
  const [saveErr, setSaveErr] = useState(false);
  const saveCats = useCategories(saveSpaceId || defaultSpaceId || undefined);
  const list = useQuery({
    queryKey: ['conversations', 'qa', ''],
    queryFn: () => listConversations('qa'),
  });
  const [picked, setPicked] = useState('');
  const id = picked || list.data?.items?.[0]?.id || '';
  const detail = useQuery({
    queryKey: ['conversation', id],
    queryFn: () => getConversation(id),
    enabled: !!id,
  });
  const [text, setText] = useState('');
  const [sendErr, setSendErr] = useState<unknown>(null);
  const [org, setOrg] = useState<OrganizeResult | null>(null);
  const [orgErr, setOrgErr] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  // 首问的详情 GET 可能还没有 data。refetchQueries 的 cancelRefetch 这时不会取消它，
  // 空列表会被 staleTime 留住。先取消，再强制取回这次流落下的消息。
  const turn = useTurn(async (convId) => {
    await qc.cancelQueries({ queryKey: ['conversation', convId] });
    await qc.query({
      queryKey: ['conversation', convId],
      queryFn: () => getConversation(convId),
      staleTime: 0,
    });
  });
  // Request still omits unused Scope keys. Schema requires all three; fill is a follow-up.
  const scope = (): Scope =>
    (mode === 'all'
      ? { mode: 'all' }
      : mode === 'categories'
        ? { mode: 'categories', space_id: current, category_ids: cat ? [cat] : [] }
        : { mode: 'space', space_id: current }) as Scope;

  const submit = async (content: string, retryOf?: string) => {
    setSendErr(null);
    let convId = id;
    try {
      if (!convId) {
        const c = await createConversation({ type: 'qa', use_kb: true, space_scope: scope() });
        convId = c.id!;
        // 观察者挂上时数据仍新鲜，不会再发一次和流重叠的 GET。
        qc.setQueryData(['conversation', convId], { ...c, messages: [] });
        setPicked(convId);
      } else {
        await updateConversation(convId, { use_kb: true, space_scope: scope() });
      }
    } catch (e) {
      setSendErr(e);
      return;
    }
    // 失败留在输入框。只有即将发出才清空。
    if (!retryOf) setText('');
    turn.send(convId, content, retryOf);
  };

  const save = async (m: Message) => {
    setOrgErr(null);
    try {
      const r = await runOrganize({ source: { text: m.content || '问答' } });
      const spaceId = defaultSpaceId;
      setSaveSpaceId(spaceId);
      setSaveCategoryId(mode === 'categories' && cat ? cat : (saveCats.data?.[0]?.id ?? ''));
      setSaveErr(false);
      setOrg(r);
    } catch (e) {
      // 整理失败不打开空确认框，回答气泡留着。
      setOrgErr(e);
    }
  };
  useEffect(() => {
    const list = saveCats.data;
    if (!org || !saveSpaceId || !list) return;
    setSaveCategoryId((cur) => (list.some((c) => c.id === cur) ? cur : (list[0]?.id ?? '')));
  }, [org, saveSpaceId, saveCats.data]);
  const confirm = async () => {
    if (!org?.task_id || saving || !saveCategoryId) return;
    setSaving(true);
    setSaveErr(false);
    try {
      const items = (org.items ?? []).map(
        (it) =>
          ({
            ...it,
            source_type: 'ai' as const,
            space_id: saveSpaceId || undefined,
            category_id: saveCategoryId,
          }) satisfies EntryInput,
      );
      await confirmOrganize(org.task_id, { items });
      void qc.invalidateQueries({ queryKey: ['entries'] });
      void qc.invalidateQueries({ queryKey: ['spaces'] });
      setOrg(null);
    } catch {
      setSaveErr(true);
    } finally {
      setSaving(false);
    }
  };
  const closeSave = () => {
    setOrg(null);
    setSaveErr(false);
  };

  const messages = detail.data?.messages ?? [];
  const orgFault = orgErr ? organizeErrorKey(orgErr) : null;
  return (
    <div data-page="P08" className={`flex h-full flex-col gap-3 p-4 ${narrowPage}`}>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <XiaojiMini size={24} />
          <h2 className="text-sm text-ink">问老己</h2>
        </div>
        <QuotaBadge quotaKey="qa_daily" className="max-w-full" />
      </header>
      <label className="flex flex-col gap-1 text-xs text-fg-2">
        范围
        <select
          aria-label="范围"
          className={`h-11 rounded border border-border bg-card px-2 text-sm text-ink ${narrowSelect}`}
          value={mode ?? 'space'}
          onChange={(e) => setMode(e.target.value as Scope['mode'])}
        >
          <option value="space">当前空间</option>
          <option value="categories">指定分类</option>
          <option value="all">全部空间</option>
        </select>
      </label>
      {mode === 'categories' && (
        <select
          aria-label="分类"
          className={`h-11 rounded border border-border bg-card px-2 text-sm text-ink ${narrowSelect}`}
          value={cat}
          onChange={(e) => setCat(e.target.value)}
        >
          <option value="">选择分类</option>
          {(cats.data ?? []).map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      )}
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto">
        <Bubbles
          messages={messages}
          live={turn.live}
          busy={turn.busy}
          onSave={(m) => void save(m)}
          onRetry={(m) => {
            const content = userContentBefore(messages, m.id!);
            if (content) void submit(content, m.id);
          }}
          onFeedback={(m, feedback) => {
            void setFeedback(m.id!, feedback).then(() =>
              qc.invalidateQueries({ queryKey: ['conversation', id] }),
            );
          }}
        />
      </div>
      {turn.exhausted && turn.err?.code !== 'QUOTA_EXCEEDED' && (
        <ErrorText copyKey="quota.exhausted" vars={{ 功能: QUOTA_LABEL.qa_daily }} />
      )}
      <TurnFailure err={turn.err} messages={messages} onRetry={(retryOf) => turn.retry(retryOf)} />
      <AskMutationError error={sendErr} />
      {orgFault && <ErrorText copyKey={orgFault.key} vars={orgFault.vars} />}
      <Disclaimer />
      <Composer
        value={text}
        onChange={setText}
        onSubmit={(v) => void submit(v)}
        max={CHAT_MAX}
        disabled={turn.exhausted}
        busy={turn.busy}
        onStop={turn.stop}
        placeholder="继续追问…"
      />
      <Dialog
        open={!!org}
        onClose={closeSave}
        title="存为条目"
        footer={
          <>
            <Button type="button" variant="secondary" onClick={closeSave}>
              取消
            </Button>
            <Button
              type="button"
              disabled={saving || !saveCategoryId}
              onClick={() => void confirm()}
            >
              确认入库
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-2 sm:flex-row">
          <select
            aria-label="空间"
            data-testid="drawer-space"
            className={selectCls}
            value={saveSpaceId}
            onChange={(e) => setSaveSpaceId(e.target.value)}
          >
            {spaces.data?.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          <select
            aria-label="分类"
            data-testid="drawer-category"
            className={selectCls}
            value={saveCategoryId}
            onChange={(e) => setSaveCategoryId(e.target.value)}
          >
            <option value="">未分类</option>
            {saveCats.data?.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
              </option>
            ))}
          </select>
        </div>
        <ul className="mt-2 flex flex-col gap-2">
          {(org?.items ?? []).map((it, i) => (
            <li key={i} className="text-sm text-ink">
              {it.title}
            </li>
          ))}
        </ul>
        {saveErr && <ErrorText copyKey="common.error" className="mt-2" />}
      </Dialog>
    </div>
  );
}
