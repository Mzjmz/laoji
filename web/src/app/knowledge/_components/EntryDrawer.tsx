'use client';
/** P06 录入抽屉：手写/粘贴、上传两个 tab；空间和分类下拉；「直接保存」「提交 AI 整理」。S7 上传校验、S8 整理中/超时、S36 次数用完。 */
import { useEffect, useRef, useState } from 'react';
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
import { createEntry, limitOf, uploadFile, type UploadFile } from '@/lib/knowledge/api';
import { uploadErrorKey } from '@/lib/knowledge/organize-errors';
import { useCategories, useSpaces } from '@/lib/knowledge/queries';
import { narrowPage, narrowSelect, touchTarget } from '@/lib/responsive';
import { cn } from '@/lib/utils';
import { useComposer } from './composer';
import { useKbSelection } from './use-kb-selection';
import { useOrganize } from './use-organize';

type Tab = 'text' | 'file';
const selectCls = `h-11 rounded border border-border bg-card px-4 text-sm text-ink ${narrowSelect}`;
const DRAWER_TITLE = '标题（可空，默认取第一行）';
const DRAWER_TEXT = '写下或粘贴笔记';

export function EntryDrawer() {
  const c = useComposer();
  const qc = useQueryClient();
  const toast = useToast();
  const spaces = useSpaces();
  const sel = useKbSelection(spaces.data);
  const [tab, setTab] = useState<Tab>('text');
  const [spaceId, setSpaceId] = useState<string | undefined>();
  const [categoryId, setCategoryId] = useState<string | undefined>();
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [file, setFile] = useState<UploadFile | null>(null);
  const [uploadErr, setUploadErr] = useState<ReturnType<typeof uploadErrorKey> | null>(null);
  const [busy, setBusy] = useState(false);
  const org = useOrganize();
  const cats = useCategories(spaceId);
  const appliedEpoch = useRef<number | null>(null);

  useEffect(() => {
    if (!c.drawerOpen) {
      appliedEpoch.current = null;
      return;
    }
    // 同一次打开只套用一次。用户改空间或正文后，选择结果变化不再覆盖。
    if (appliedEpoch.current === c.drawerEpoch) return;
    const pre = c.drawerPrefill;
    // 没有预填空间时，等空间列表出来再落到 use-kb-selection，避免打开早于请求。
    if (!pre?.spaceId && spaces.isPending) return;
    appliedEpoch.current = c.drawerEpoch;
    if (pre) {
      setSpaceId(pre.spaceId ?? sel.spaceId);
      setCategoryId(pre.categoryId);
    } else {
      setSpaceId(sel.spaceId);
      setCategoryId(sel.categoryId);
    }
    setText(c.drawerText);
    setFile(null);
    setUploadErr(null);
    setTab('text');
  }, [
    c.drawerEpoch,
    c.drawerOpen,
    c.drawerPrefill,
    c.drawerText,
    sel.categoryId,
    sel.spaceId,
    spaces.isPending,
  ]);

  const hasSource = tab === 'text' ? text.trim().length > 0 : !!file;
  const canSave = tab === 'text' && !!text.trim() && !!spaceId && !busy && !org.running;
  const canOrganize = hasSource && !!spaceId && !org.exhausted && !org.running && !busy;

  const directSave = async () => {
    if (!canSave || !spaceId) return;
    setBusy(true);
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
      throw e;
    } finally {
      setBusy(false);
    }
  };

  const organize = async () => {
    if (!canOrganize || !spaceId) return;
    const body = tab === 'text' ? { source: { text } } : { source: { file_ids: [file!.id!] } };
    const r = await org.run(body);
    if (!r) return; // 超时 / 失败：原文保留在抽屉里，可重试
    c.setSession({ result: r, body, spaceId, categoryId, text: tab === 'text' ? text : undefined });
    c.closeDrawer();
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
        {org.running && (
          <p data-cell="S8" data-testid="organizing" className="text-xs text-fg-2">
            整理中，最长约 60 秒…
          </p>
        )}
        {org.error && (
          <ErrorText data-testid="organize-error" copyKey={org.error.key} vars={org.error.vars} />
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
