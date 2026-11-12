'use client';
import { useEffect, useId, useRef, useState, type MouseEvent } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import type { components } from '@/api/generated/schema';
import { Button } from '@/components/ui/Button';
import { ErrorText } from '@/components/ui/ErrorText';
import { useToast } from '@/components/ui/Toast';
import { QUOTA_LABEL, qk, useQuota } from '@/lib/api/hooks';
import { request } from '@/lib/api/client';
import { getMe } from '@/lib/auth/api';
import { ApiError } from '@/lib/errors';
import { t } from '@/lib/i18n';
import { listEntries } from '@/lib/knowledge/api';
import { useSpaces } from '@/lib/knowledge/queries';

type ExportJob = components['schemas']['ExportJob'] & {
  quota_remaining?: number;
  warn80?: boolean;
};
type ExportBody = { scope: 'all' } | { scope: 'space'; space_id: string };

/** 与退出登录的前缀 laoji:export-job 同一条。只记当前用户最近一次任务。 */
function exportJobKey(userId: string): string {
  return `laoji:export-job:${userId}`;
}

/** GET 404 / 403 / 410 是死 id。留下的话刷新还会去打同一个地址。 */
function isDeadExportError(error: unknown): error is ApiError {
  return (
    error instanceof ApiError &&
    (error.status === 404 || error.status === 403 || error.status === 410 || error.code === 'GONE')
  );
}

function dropExportJob(userId: string | null, jobId: string) {
  if (!userId || typeof window === 'undefined') return;
  const key = exportJobKey(userId);
  if (window.localStorage.getItem(key) === jobId) window.localStorage.removeItem(key);
}

function limitVars(error: ApiError | null): Record<string, string | number> {
  const seconds = error?.retryAfter ?? 60;
  return { 功能: QUOTA_LABEL.export_daily, X: Math.max(1, Math.ceil(seconds / 60)) };
}

/**
 * 按钮状态给读屏。只用已有词：加载中是附录 F common.loading，可点是按钮上的「导出」，
 * 链接出来是「下载」。错误和空态仍由旁边的 alert 播报，这里留空，避免说两遍。
 * 文案放在 sr-only 里，页面上看不见新句子。
 */
function exportLiveText(input: {
  entriesReady: boolean;
  inFlight: boolean;
  downloadReady: boolean;
  canStart: boolean;
}): string {
  if (!input.entriesReady || input.inFlight) return t('common.loading');
  if (input.downloadReady) return '下载';
  if (input.canStart) return '导出';
  return '';
}

/**
 * 数据导出：全部，或从空间列表选一个空间。
 * 只打现有 POST /exports 与 GET /exports/{exportId}。zip 结构由服务端生成。
 * 最近一次任务 id 记在 laoji:export-job:<Profile.id>。刷新后接着 GET，不再 POST。
 */
export function ExportPanel() {
  const emptyNoteId = useId();
  const spaces = useSpaces();
  const quota = useQuota();
  const toast = useToast();
  const warnedJob = useRef<string | null>(null);
  const [scope, setScope] = useState<'all' | 'space'>('all');
  const [spaceId, setSpaceId] = useState<string | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<ApiError | null>(null);
  /** 下载请求不是查询，TypeError 不会进 job.error。 */
  const [downloadFault, setDownloadFault] = useState(false);
  const me = useQuery({ queryKey: qk.me, queryFn: getMe, retry: false });
  const userId = me.data?.id || null;
  const userIdRef = useRef(userId);
  userIdRef.current = userId;
  const hydratedUser = useRef<string | null>(null);
  /** /me 还没回来时先记下 id，避免 onSuccess 写丢。 */
  const pendingSave = useRef<string | null>(null);

  useEffect(() => {
    if (!userId) return;
    if (pendingSave.current) {
      window.localStorage.setItem(exportJobKey(userId), pendingSave.current);
      pendingSave.current = null;
    }
    if (hydratedUser.current === userId) return;
    hydratedUser.current = userId;
    const saved = window.localStorage.getItem(exportJobKey(userId));
    if (saved) setJobId((current) => current ?? saved);
  }, [userId]);

  const options = (spaces.data ?? []).flatMap((space) =>
    space.id ? [{ id: space.id, name: space.name ?? space.id }] : [],
  );
  const chosen =
    spaceId && options.some((space) => space.id === spaceId) ? spaceId : (options[0]?.id ?? '');

  const entries = useQuery({
    queryKey: ['export-entries', scope, scope === 'space' ? chosen : ''],
    queryFn: () => listEntries(scope === 'space' ? { space_id: chosen, limit: 1 } : { limit: 1 }),
    enabled: scope === 'all' || chosen !== '',
    refetchOnWindowFocus: false,
  });

  const create = useMutation({
    mutationFn: (body: ExportBody) => request<ExportJob>('post', '/exports', { body }),
    onMutate: () => {
      setDownloadError(null);
      setDownloadFault(false);
      setJobId(null);
    },
    onSuccess: (job) => {
      if (!job.id) return;
      setJobId(job.id);
      const id = userIdRef.current;
      if (id) window.localStorage.setItem(exportJobKey(id), job.id);
      else pendingSave.current = job.id;
    },
  });

  const job = useQuery({
    queryKey: ['export-job', jobId],
    queryFn: () =>
      request<ExportJob>('get', '/exports/{exportId}', { params: { exportId: jobId ?? '' } }),
    enabled: !!jobId,
    refetchOnWindowFocus: false,
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      const error = query.state.error;
      if (error instanceof ApiError) return false;
      if (status === 'queued' || status === 'generating') return 1000;
      // 断网还没有终态：同一个 id 留着，回来继续轮询。
      if (error) return 1000;
      return false;
    },
  });

  useEffect(() => {
    if (!jobId || !isDeadExportError(job.error)) return;
    dropExportJob(userIdRef.current, jobId);
    if (pendingSave.current === jobId) pendingSave.current = null;
  }, [job.error, jobId]);

  useEffect(() => {
    const data = job.data;
    if (!data?.id || data.status !== 'succeeded') return;
    // 刷新后 GET 仍可能带上当时的 warn80。同一个任务只提示一次。
    const mark = userId ? `laoji:export-job-warn:${userId}:${data.id}` : null;
    if (mark && window.localStorage.getItem(mark) === '1') {
      warnedJob.current = data.id;
      return;
    }
    if (warnedJob.current === data.id) {
      if (mark && data.warn80 === true) window.localStorage.setItem(mark, '1');
      return;
    }
    warnedJob.current = data.id;
    if (data.warn80 !== true || typeof data.quota_remaining !== 'number') return;
    if (!quota.applyRemaining('export_daily', data.quota_remaining, true)) return;
    if (mark) window.localStorage.setItem(mark, '1');
    toast(
      t('quota.warn80', { 功能: QUOTA_LABEL.export_daily, n: data.quota_remaining }),
      'quota.warn80',
    );
  }, [job.data, quota, toast, userId]);

  const postError = create.error instanceof ApiError ? create.error : null;
  const jobError = job.error instanceof ApiError ? job.error : null;
  const visibleError = downloadError ?? jobError ?? postError;
  const networkFault =
    downloadFault ||
    (create.error != null && !(create.error instanceof ApiError)) ||
    (job.error != null && !(job.error instanceof ApiError));
  const noSpaces = spaces.isSuccess && options.length === 0;
  const empty =
    (entries.isSuccess && entries.data.items.length === 0) || (scope === 'space' && noSpaces);
  const limited =
    postError?.code === 'QUOTA_EXCEEDED' ||
    postError?.code === 'RATE_LIMITED' ||
    postError?.code === 'EXPORT_EMPTY';
  const status = job.data?.status;
  const showEmptyNote = empty && !visibleError && !networkFault && status !== 'failed';
  const dead = isDeadExportError(visibleError);
  // 有 id 但还没到终态（含刚恢复、或轮询断网）时继续占着按钮，避免再 POST 扣一次。
  const inFlight =
    create.isPending || (!!jobId && status !== 'succeeded' && status !== 'failed' && !dead);
  const entriesReady = entries.isSuccess || (scope === 'space' && noSpaces);
  const buttonDisabled =
    !entriesReady || empty || limited || inFlight || (scope === 'space' && chosen === '');
  const expired = visibleError?.status === 410 || visibleError?.code === 'GONE';
  const downloadUrl =
    !expired && job.data?.status === 'succeeded' ? (job.data.download_url ?? null) : null;
  const live = exportLiveText({
    entriesReady,
    inFlight,
    downloadReady: !!downloadUrl,
    canStart: !buttonDisabled,
  });

  function onExport() {
    if (buttonDisabled) return;
    const body: ExportBody =
      scope === 'all' ? { scope: 'all' } : { scope: 'space', space_id: chosen };
    create.mutate(body);
  }

  async function onDownload(event: MouseEvent<HTMLAnchorElement>) {
    event.preventDefault();
    if (!jobId) return;
    setDownloadFault(false);
    setDownloadError(null);
    try {
      const fresh = await request<ExportJob>('get', '/exports/{exportId}', {
        params: { exportId: jobId },
      });
      if (fresh.download_url) window.open(fresh.download_url, '_blank', 'noopener,noreferrer');
    } catch (error) {
      if (error instanceof ApiError) {
        setDownloadError(error);
        if (isDeadExportError(error)) dropExportJob(userIdRef.current, jobId);
      } else {
        setDownloadFault(true);
      }
    }
  }

  return (
    <section aria-label="数据导出" className="flex max-w-md flex-col gap-3">
      <h1 className="text-base text-ink">数据导出</h1>
      <fieldset className="flex flex-col gap-2">
        <legend className="text-sm text-fg-2">全部 / 指定空间</legend>
        <label className="flex items-center gap-2 text-sm text-ink">
          <input
            type="radio"
            name="export-scope"
            value="all"
            checked={scope === 'all'}
            onChange={() => setScope('all')}
          />
          全部
        </label>
        <label className="flex items-center gap-2 text-sm text-ink">
          <input
            type="radio"
            name="export-scope"
            value="space"
            checked={scope === 'space'}
            onChange={() => setScope('space')}
          />
          指定空间
        </label>
      </fieldset>
      {scope === 'space' && options.length > 0 ? (
        <label className="flex flex-col gap-1 text-sm text-fg-2">
          空间
          <select
            aria-label="空间"
            className="rounded bg-card px-3 py-2 text-sm text-ink"
            value={chosen}
            onChange={(event) => setSpaceId(event.target.value)}
          >
            {options.map((space) => (
              <option key={space.id} value={space.id}>
                {space.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <Button
        type="button"
        onClick={onExport}
        disabled={buttonDisabled}
        aria-busy={inFlight || undefined}
        aria-describedby={showEmptyNote ? emptyNoteId : undefined}
      >
        {QUOTA_LABEL.export_daily}
      </Button>
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-copy-key={live === t('common.loading') ? 'common.loading' : undefined}
        className="sr-only"
      >
        {live}
      </div>
      {visibleError ? (
        <ErrorText error={visibleError} ctx="export" vars={limitVars(visibleError)} />
      ) : networkFault || status === 'failed' ? (
        <ErrorText copyKey="common.error" />
      ) : empty ? (
        <div className="flex flex-wrap items-baseline gap-2">
          <ErrorText id={emptyNoteId} copyKey="export.empty" />
          <a
            href="/knowledge/new"
            className="text-sm text-primary-deep"
            data-copy-key="export.go_new"
          >
            {t('export.go_new')}
          </a>
        </div>
      ) : null}
      {downloadUrl ? (
        <a
          href={downloadUrl}
          className="text-sm text-primary-deep"
          onClick={(event) => {
            void onDownload(event);
          }}
        >
          下载
        </a>
      ) : null}
    </section>
  );
}
