'use client';
/** P06 录入抽屉：手写/粘贴、上传两个 tab；空间和分类下拉；「直接保存」「提交 AI 整理」。S7 上传校验、S8 整理中、S36 次数用完。 */
import { useEffect, useState } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/Button';
import { QuotaBlockedClick } from '@/components/ui/QuotaBlockedClick';
import { Drawer } from '@/components/ui/Drawer';
import { ErrorText } from '@/components/ui/ErrorText';
import { Input, Textarea } from '@/components/ui/Input';
import { QuotaBadge } from '@/components/ui/QuotaBadge';
import { useToast } from '@/components/ui/Toast';
import { UploadZone } from '@/components/ui/UploadZone';
import { ApiError, resolveError } from '@/lib/errors';
import { hasKey, t, type CopyKey } from '@/lib/i18n';
import {
  abandonOrganize,
  createEntry,
  limitOf,
  uploadFile,
  type OrganizeBody,
  type UploadFile,
} from '@/lib/knowledge/api';
import { uploadErrorKey } from '@/lib/knowledge/organize-errors';
import { useCategories, useSpaces } from '@/lib/knowledge/queries';
import { narrowPage, narrowSelect, touchTarget } from '@/lib/responsive';
import { cn } from '@/lib/utils';
import { useComposer } from './composer';
import { OrganizeActivity, useElapsed } from './OrganizeActivity';
import { OrganizeCompare } from './OrganizeCompare';
import { useKbSelection } from './use-kb-selection';
import { useOrganize } from './use-organize';

type Tab = 'text' | 'file';
const selectCls = `h-11 rounded border border-border bg-card px-4 text-sm text-ink ${narrowSelect}`;
const DRAWER_TITLE = '标题（可空，默认取第一行）';
const DRAWER_TEXT = '写下或粘贴笔记';
/** 服务端真实失败才给重试和放弃。次数用完仍只显示额度文案。 */
const REAL_FAILURE = new Set<string>(['ai.failed', 'organize.timeout', 'ai.circuit_open']);

function asRealFailure(key: string | undefined): CopyKey | null {
  if (!key || !hasKey(key) || !REAL_FAILURE.has(key)) return null;
  return key;
}

type SpaceLike = { id?: string; type?: string; is_system?: boolean };

/** 预填 id 不在列表里就丢掉。然后：地址栏当前空间、第一个非系统岗位空间、第一个非读书系统空间。 */
export function resolveDrawerSpace(
  spaces: SpaceLike[] | undefined,
  prefillId: string | undefined,
  selectedId: string | undefined,
): string | undefined {
  const list = spaces ?? [];
  const known = (id?: string) => !!id && list.some((space) => space.id === id);
  if (known(prefillId)) return prefillId;
  if (known(selectedId)) return selectedId;
  const role = list.find((space) => !space.is_system && space.type === 'role');
  if (role?.id) return role.id;
  return list.find((space) => !(space.is_system && space.type === 'reading'))?.id;
}

/** 分类只在它属于这个空间时留下。显式 category 优先于清单 target。 */
export function resolveDrawerCategory(
  categories: { id?: string }[] | undefined,
  categoryId: string | undefined,
  targetCategoryId: string | undefined,
): string | undefined {
  const ids = new Set(categories?.map((category) => category.id));
  if (categoryId && ids.has(categoryId)) return categoryId;
  if (targetCategoryId && ids.has(targetCategoryId)) return targetCategoryId;
  return undefined;
}

export function EntryDrawer() {
  const c = useComposer();
  const qc = useQueryClient();
  const toast = useToast();
  const params = useSearchParams();
  const spaces = useSpaces();
  const sel = useKbSelection(spaces.data);
  const selectedSpaceId = params?.get('space') ?? undefined;
  const [tab, setTab] = useState<Tab>('text');
  const [spaceId, setSpaceId] = useState<string | undefined>();
  const [categoryId, setCategoryId] = useState<string | undefined>();
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [file, setFile] = useState<UploadFile | null>(null);
  const [uploadErr, setUploadErr] = useState<ReturnType<typeof uploadErrorKey> | null>(null);
  const [saveErr, setSaveErr] = useState<ApiError | 'other' | null>(null);
  const [busy, setBusy] = useState(false);
  const org = useOrganize();
  const pathname = usePathname() ?? '';
  const restore = c.organizeRestore;
  const showRunning = org.running || (restore?.phase === 'running' && !org.running);
  const elapsed = useElapsed(
    showRunning ? (org.running ? org.startedAt : (restore?.startedAt ?? null)) : null,
  );
  const [appliedEpoch, setAppliedEpoch] = useState<number | null>(null);
  const applying = c.drawerOpen && appliedEpoch !== c.drawerEpoch;
  const draftSpaceId = applying
    ? resolveDrawerSpace(spaces.data, c.drawerPrefill?.spaceId, selectedSpaceId)
    : undefined;
  const cats = useCategories(applying ? draftSpaceId : spaceId);

  useEffect(() => {
    if (!c.drawerOpen) {
      if (appliedEpoch !== null) setAppliedEpoch(null);
      return;
    }
    // 同一次打开只套用一次。用户改空间或正文后，选择结果变化不再覆盖。
    if (appliedEpoch === c.drawerEpoch) return;
    // 空间列表没回来之前不能判断预填 id 在不在，也不能落到岗位空间。
    if (spaces.isPending) return;
    const pre = c.drawerPrefill;
    const nextSpace = resolveDrawerSpace(spaces.data, pre?.spaceId, selectedSpaceId);
    const rawCategory = pre ? pre.categoryId : sel.categoryId;
    const rawTarget = pre?.targetCategoryId;
    if (nextSpace && (rawCategory || rawTarget) && cats.isPending) return;
    setAppliedEpoch(c.drawerEpoch);
    setSpaceId(nextSpace);
    setCategoryId(nextSpace ? resolveDrawerCategory(cats.data, rawCategory, rawTarget) : undefined);
    setText(c.drawerText);
    setFile(null);
    setUploadErr(null);
    setSaveErr(null);
    setTab('text');
  }, [
    appliedEpoch,
    c.drawerEpoch,
    c.drawerOpen,
    c.drawerPrefill,
    c.drawerText,
    cats.data,
    cats.isPending,
    sel.categoryId,
    selectedSpaceId,
    spaces.data,
    spaces.isPending,
  ]);

  const hasSource = tab === 'text' ? text.trim().length > 0 : !!file;
  const canSave = tab === 'text' && !!text.trim() && !!spaceId && !busy && !showRunning;
  const canOrganize = hasSource && !!spaceId && !org.exhausted && !showRunning && !busy;
  const liveError = showRunning ? null : org.error;
  const restoredKey =
    !showRunning && !liveError && restore?.phase === 'failed'
      ? asRealFailure(restore.errorKey)
      : null;
  const retryable = (liveError ? REAL_FAILURE.has(liveError.key) : !!restoredKey) && !showRunning;
  const abandonId = org.failedTaskId ?? (restore?.phase === 'failed' ? restore.taskId : null);

  const directSave = async () => {
    if (!canSave || !spaceId) return;
    setBusy(true);
    setSaveErr(null);
    try {
      await createEntry({
        space_id: spaceId,
        category_id: categoryId,
        title: (title.trim() || text.trim().split('\n')[0]!).slice(0, 100),
        content_md: text,
        source_type: 'paste',
        status: 'active',
      });
      toast('已保存');
      void qc.invalidateQueries({ queryKey: ['entries'] });
      void qc.invalidateQueries({ queryKey: ['spaces'] });
      setTitle('');
      setText('');
      c.closeDrawer();
    } catch (e) {
      // 409 LIMIT_EXCEEDED resource=entry：toast，不放小己。
      if (e instanceof ApiError && limitOf(e)?.resource === 'entry') {
        const r = resolveError(e);
        toast(r.text, r.key);
        return;
      }
      // 其它失败留在抽屉里。再 throw 会被 void directSave() 变成未处理拒绝。
      setSaveErr(e instanceof ApiError ? e : 'other');
    } finally {
      setBusy(false);
    }
  };

  const organize = async () => {
    if (!canOrganize || !spaceId) return;
    const body: OrganizeBody = {
      ...(tab === 'text' ? { source: { text } } : { source: { file_ids: [file!.id!] } }),
      ...(spaceId ? { space_id: spaceId } : {}),
      ...(categoryId ? { category_id: categoryId } : {}),
    };
    // 重试先把上一条失败标成已处理，否则放弃新的失败后，旧的会再被列出来。
    const previousId = org.failedTaskId ?? (restore?.phase === 'failed' ? restore.taskId : null);
    if (previousId) {
      try {
        await abandonOrganize(previousId);
        if (c.organizeRestore?.taskId === previousId) c.setOrganizeRestore(null);
      } catch {
        // 旧记录没标掉也继续提交。列表只带最近一条未放弃的失败。
      }
    }
    const r = await org.run(body);
    if (!r) return; // 超时 / 失败：原文保留在抽屉里，可重试
    c.setOrganizeRestore(null);
    c.setSession({ result: r, body, spaceId, categoryId, text: tab === 'text' ? text : undefined });
    // 列表页关掉抽屉，由条目列表展示对比。新建页没有列表，对比留在抽屉里。
    if (pathname === '/knowledge/new') c.setResultInDrawer(true);
    else c.closeDrawer();
  };

  const abandon = async () => {
    if (!abandonId || busy) return;
    setBusy(true);
    try {
      await abandonOrganize(abandonId);
    } catch {
      return;
    } finally {
      setBusy(false);
    }
    org.clearFailure();
    c.setOrganizeRestore(null);
    c.setSession(null);
  };

  const onFile = async (f: File) => {
    setUploadErr(null);
    setFile(null);
    setBusy(true);
    try {
      setFile(await uploadFile(f));
    } catch (e) {
      setUploadErr(uploadErrorKey(e, f.name.split('.').pop()));
    } finally {
      setBusy(false);
    }
  };

  if (c.drawerOpen && c.resultInDrawer && c.session) {
    return (
      <Drawer open={c.drawerOpen} onClose={c.closeDrawer} title="整理结果">
        <OrganizeCompare />
        <div className="mt-2 flex justify-end">
          <Button
            type="button"
            variant="ghost"
            data-testid="discard-organize"
            className={touchTarget}
            onClick={() => {
              c.setResultInDrawer(false);
              c.setSession(null);
            }}
          >
            丢弃
          </Button>
        </div>
      </Drawer>
    );
  }

  return (
    <Drawer open={c.drawerOpen} onClose={c.closeDrawer} title="录入">
      <div data-page="P06-drawer" className={`flex flex-col gap-4 ${narrowPage}`}>
        <div role="tablist" className="flex flex-wrap gap-2">
          {(
            [
              ['text', '手写 / 粘贴'],
              ['file', '上传文件'],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={tab === k}
              data-testid={`tab-${k}`}
              onClick={() => setTab(k)}
              className={cn(
                'min-h-11 rounded px-4 py-2 text-sm text-fg-2',
                tab === k && 'bg-primary-soft text-primary-deep',
              )}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="flex flex-col gap-2 sm:flex-row">
          <select
            aria-label="空间"
            data-testid="drawer-space"
            className={selectCls}
            value={spaceId ?? ''}
            onChange={(e) => {
              setSpaceId(e.target.value);
              setCategoryId(undefined);
            }}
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
            value={categoryId ?? ''}
            onChange={(e) => setCategoryId(e.target.value || undefined)}
          >
            <option value="">未分类</option>
            {cats.data?.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
              </option>
            ))}
          </select>
        </div>
        {tab === 'text' ? (
          <>
            <Input
              data-testid="drawer-title"
              aria-label={DRAWER_TITLE}
              placeholder={DRAWER_TITLE}
              maxLength={100}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
            <Textarea
              data-testid="drawer-text"
              aria-label={DRAWER_TEXT}
              maxCount={20000}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={DRAWER_TEXT}
            />
          </>
        ) : (
          <div data-cell="S7" className="flex flex-col gap-2">
            <UploadZone
              hint="拖入或点击上传 .md / .txt / .pdf，不超过 10MB"
              onFile={(f) => void onFile(f)}
              disabled={busy}
            />
            {uploadErr && <ErrorText copyKey={uploadErr.key} vars={uploadErr.vars} />}
            {file && (
              <p data-testid="uploaded" className="text-xs text-fg-2">
                已上传：{file.filename}
              </p>
            )}
          </div>
        )}
        {showRunning && (
          <div data-cell="S8" data-testid="organizing" className="flex flex-wrap items-center gap-2">
            <OrganizeActivity phase="running" />
            <span data-copy-key="common.elapsed" className="text-xs text-fg-2">
              {t('common.elapsed', elapsed)}
            </span>
            {/* 停止只占位。取消归 FX-bridge-timeout-r2，这里不接点击，也不能把进行中伪装成失败。 */}
            <Button
              type="button"
              variant="ghost"
              data-testid="organize-stop"
              data-copy-key="common.stop"
              className={touchTarget}
              disabled
            >
              {t('common.stop')}
            </Button>
          </div>
        )}
        {liveError ? (
          <ErrorText data-testid="organize-error" copyKey={liveError.key} vars={liveError.vars} />
        ) : (
          restoredKey && <ErrorText data-testid="organize-error" copyKey={restoredKey} />
        )}
        {retryable && (
          <>
            <p data-copy-key="common.no_charge" className="text-xs text-fg-3">
              {t('common.no_charge')}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                data-testid="organize-retry"
                className={touchTarget}
                disabled={!canOrganize}
                onClick={() => void organize()}
              >
                重试
              </Button>
              <Button
                type="button"
                variant="secondary"
                data-testid="organize-abandon"
                className={touchTarget}
                disabled={!abandonId}
                onClick={() => void abandon()}
              >
                放弃
              </Button>
            </div>
          </>
        )}
        {saveErr === 'other' ? (
          <ErrorText copyKey="common.error" data-testid="direct-save-error" />
        ) : (
          saveErr && <ErrorText error={saveErr} data-testid="direct-save-error" />
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <QuotaBadge quotaKey="organize_daily" className="max-w-full" />
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="secondary"
              data-testid="direct-save"
              className={touchTarget}
              disabled={!canSave}
              onClick={() => void directSave()}
            >
              直接保存
            </Button>
            <QuotaBlockedClick blocked={org.exhausted} quotaKey="organize_daily">
              <Button
                type="button"
                data-testid="organize"
                data-cell={org.exhausted ? 'S36' : undefined}
                className={cn(touchTarget, org.exhausted && 'pointer-events-none')}
                disabled={!canOrganize}
                onClick={() => void organize()}
              >
                提交 AI 整理
              </Button>
            </QuotaBlockedClick>
          </div>
        </div>
      </div>
    </Drawer>
  );
}
