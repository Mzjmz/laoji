'use client';
import { useEffect } from 'react';
import { useMutation, useQuery, useQueryClient, QueryClient } from '@tanstack/react-query';
import { request } from './client';
import { generateAnalysis, generateMatch, generateQuestions, getJobCard, retryStep } from './prep';
import { ApiError } from '@/lib/errors';
import { shanghaiQuotaDay } from '@/lib/shanghai-day';
import type { components, operations } from '@/api/generated/schema';

type JsonOf<O extends keyof operations, C extends number> =
  operations[O]['responses'] extends Record<C, { content: { 'application/json': infer T } }>
    ? T
    : never;

export type JobCard = components['schemas']['JobCard'];
export type PublicConfig = JsonOf<'getPublicConfig', 200>;
export type Quota = JsonOf<'getQuota', 200>;
export type QuotaKey = NonNullable<NonNullable<Quota['items']>[number]['key']>;

export const qk = {
  me: ['me'] as const,
  config: ['config', 'public'] as const,
  quota: ['quota'] as const,
  jobCards: ['job-cards'] as const,
  jobCard: (id: string) => ['job-cards', id] as const,
};

export const makeQueryClient = () =>
  new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2,
      },
      mutations: { retry: false },
    },
  });

export const POLL_MS = 2000;
export type JobCardPhase = JobCard['phase'];

/** 只有 phase=awaiting_retry 允许「重试此步」。running / done / failed 以及还没拿到卡时都不允许。 */
export function canRetryJobCard(c?: { phase?: JobCardPhase | null } | null): boolean {
  return c?.phase === 'awaiting_retry';
}

/**
 * 岗位卡还在推进中就继续轮询：phase=running、analyze_status=generating、
 * 任一步 step_status=running，或押题 questions_status=generating。
 * 刷新后重新挂载也继续，生成中的押题不会被当成已完成。
 */
export function isJobCardInFlight(
  c?: Pick<JobCard, 'analyze_status' | 'step_status' | 'phase' | 'questions_status'>,
) {
  if (!c) return false;
  if (
    c.phase === 'running' ||
    c.analyze_status === 'generating' ||
    c.questions_status === 'generating'
  )
    return true;
  const s = c.step_status;
  return !!s && Object.values(s).some((v) => v === 'running');
}

/** GET /config/public；服务端缓存 ≤60s，前端 staleTime 60s。 */
export const usePublicConfig = () =>
  useQuery({
    queryKey: qk.config,
    queryFn: () => request<PublicConfig>('get', '/config/public'),
    staleTime: 60_000,
  });

const quotaDayKey = ['shanghai-quota-day'] as const;

/**
 * 额度以服务端为准。挂载，以及窗口聚焦 / 可见性变化时，若上海日变了就再请求 GET /quota。
 * 不轮询，也不在本地把剩余写成满额。同一天里重复的 focus 与 visibility 只记一次。
 */
function refetchQuotaOnNewShanghaiDay(qc: QueryClient) {
  const day = shanghaiQuotaDay();
  const prev = qc.getQueryData<string>(quotaDayKey);
  if (prev === day) return;
  qc.setQueryData(quotaDayKey, day);
  if (prev !== undefined) void qc.invalidateQueries({ queryKey: qk.quota });
}

/** GET /quota；剩余 = limit −（used + reserved），由服务端给出 remaining。 */
export function useQuota() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: qk.quota, queryFn: () => request<Quota>('get', '/quota') });
  useEffect(() => {
    refetchQuotaOnNewShanghaiDay(qc);
    const onReturn = () => refetchQuotaOnNewShanghaiDay(qc);
    window.addEventListener('focus', onReturn);
    document.addEventListener('visibilitychange', onReturn);
    return () => {
      window.removeEventListener('focus', onReturn);
      document.removeEventListener('visibilitychange', onReturn);
    };
  }, [qc]);
  const item = (key: QuotaKey) => q.data?.items?.find((i) => i.key === key);
  /**
   * 业务响应（SSE done、organize 等）带回 quota_remaining / warn80 时调用，就地更新缓存。
   * 响应里的 warn80=true 表示「本次结算首次达到 80%」（服务端 quota_warn_log 去重），返回 true 时
   * 调用方提示一次 t('quota.warn80', { 功能, n })；GET /quota 的 item.warn80 是粘性状态，只用于展示。
   */
  const applyRemaining = (key: QuotaKey, remaining: number, warn80?: boolean): boolean => {
    qc.setQueryData<Quota>(qk.quota, (old) =>
      old
        ? {
            ...old,
            items: old.items?.map((i) =>
              i.key === key ? { ...i, remaining, warn80: warn80 ?? i.warn80 } : i,
            ),
          }
        : old,
    );
    return warn80 === true;
  };
  return {
    ...q,
    item,
    applyRemaining,
    refresh: () => qc.invalidateQueries({ queryKey: qk.quota }),
    /** 发起预留时先把剩余减 1，并拉一次 GET /quota。不是轮询。调用方在结束时释放。 */
    holdOne: (key: QuotaKey) => holdQuotaOne(qc, key),
  };
}

/**
 * 乐观剩余 −1，同时发一次 GET /quota。
 * 这次响应若比乐观值更高（服务端还没记上预留），不把芯片抬回去。
 * 取消之后不再写入，结束时的 refresh / applyRemaining 以服务端为准。
 */
function holdQuotaOne(qc: QueryClient, key: QuotaKey): () => void {
  const current = qc.getQueryData<Quota>(qk.quota);
  let floor: number | undefined;
  if (current?.items) {
    const items = current.items.map((item) => {
      if (item.key !== key || typeof item.remaining !== 'number') return item;
      const remaining = Math.max(0, item.remaining - 1);
      floor = remaining;
      const reserved = typeof item.reserved === 'number' ? item.reserved + 1 : item.reserved;
      return { ...item, remaining, reserved };
    });
    qc.setQueryData<Quota>(qk.quota, { ...current, items });
  }
  let cancelled = false;
  void request<Quota>('get', '/quota')
    .then((server) => {
      if (cancelled) return;
      if (floor === undefined || !server.items) {
        qc.setQueryData(qk.quota, server);
        return;
      }
      const cap = floor;
      qc.setQueryData<Quota>(qk.quota, (prev) => ({
        ...server,
        items: server.items?.map((item) => {
          if (item.key !== key || typeof item.remaining !== 'number') return item;
          const shown = prev?.items?.find((row) => row.key === key)?.remaining;
          const serverRemaining = item.remaining;
          const remaining =
            typeof shown === 'number'
              ? Math.min(shown, serverRemaining, cap)
              : Math.min(serverRemaining, cap);
          return { ...item, remaining };
        }),
      }));
    })
    .catch(() => undefined);
  return () => {
    cancelled = true;
  };
}

export const useJobCard = (id: string, opts: { pollMs?: number } = {}) =>
  useQuery({
    queryKey: qk.jobCard(id),
    queryFn: () => getJobCard(id),
    refetchInterval: (q) => (isJobCardInFlight(q.state.data) ? (opts.pollMs ?? POLL_MS) : false),
  });

type JobAction = 'breakdown' | 'match' | 'retry' | 'questions';
const jobAction = {
  breakdown: generateAnalysis,
  match: generateMatch,
  retry: retryStep,
  questions: generateQuestions,
} as const;
/**
 * 生成/重新生成/重试：成功后写入缓存并开始轮询；失败抛 ApiError，交给 handleApiError(e, 'prep')。
 * retry 在发出请求前读缓存：只有 phase=awaiting_retry 才请求，否则 409 STATE_CONFLICT，不打网络。
 */
export function useJobCardAction(id: string, action: JobAction) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => {
      if (action === 'retry' && !canRetryJobCard(qc.getQueryData<JobCard>(qk.jobCard(id)))) {
        return Promise.reject(
          new ApiError(409, {
            code: 'STATE_CONFLICT',
            message: '仅 phase=awaiting_retry 时可以重试',
          }),
        );
      }
      return jobAction[action](id);
    },
    onSuccess: (card) => {
      qc.setQueryData(qk.jobCard(id), card);
      qc.invalidateQueries({ queryKey: qk.quota });
    },
    onError: (e) => {
      if (e instanceof ApiError && (e.code === 'STATE_CONFLICT' || e.code === 'TASK_IN_PROGRESS'))
        qc.invalidateQueries({ queryKey: qk.jobCard(id) });
    },
  });
}

/** {功能} 插值用的中文名（PRD 未给出统一表，见问题清单 Q-COPY-2）。 */
export const QUOTA_LABEL: Record<QuotaKey, string> = {
  qa_daily: '问答',
  organize_daily: 'AI 整理',
  jobprep_daily: '岗位解析',
  questions_daily: '押题',
  ppt_daily: 'PPT 生成',
  export_daily: '导出',
};
