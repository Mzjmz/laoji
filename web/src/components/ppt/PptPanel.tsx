'use client';

/** P13 四步面板。大纲重新生成留给 Q13-07，这里不接。 */
import { useEffect, useReducer, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ErrorText } from '@/components/ui/ErrorText';
import { useToast } from '@/components/ui/Toast';
import { GenerateStep } from '@/components/ppt/GenerateStep';
import { OutlineStep } from '@/components/ppt/OutlineStep';
import { PptDonePage } from '@/components/ppt/PptDonePage';
import { ScopeStep } from '@/components/ppt/ScopeStep';
import { PPT_TEMPLATE_DEFAULT_ID, TemplateStep } from '@/components/ppt/TemplateStep';
import { ENTRY_TITLE_MAX } from '@/lib/code-point-length';
import { ApiError } from '@/lib/errors';
import { t, type CopyKey } from '@/lib/i18n';
import { POLL_MS, qk, useQuota } from '@/lib/api/hooks';
import { getMe } from '@/lib/auth/api';
import { createEntry } from '@/lib/knowledge/api';
import { kqk } from '@/lib/knowledge/queries';
import { readingTargetName, resolveReadingTarget } from '@/lib/knowledge/reading-target';
import { track } from '@/lib/track';
import {
  generate,
  generateOutline,
  getProject,
  listTemplates,
  saveOutline as savePptOutline,
  type PptUpdate,
} from '@/lib/ppt/api';
import { loadOrCreatePptProject, pptPanelFromProject } from '@/lib/ppt/restore';
import {
  pptStepMarks,
  pptStepsReducer,
  pptStepsState,
  type OutlinePage,
  type PptScope,
  type PptStep,
  type PptStepsAction,
  type PptStepsState,
} from '@/lib/ppt/steps';

const LABEL: Record<PptStep, string> = {
  scope: '范围',
  outline: '大纲',
  template: '模板',
  generate: '生成',
};

type PanelAction = PptStepsAction | { type: 'sync'; patch: Partial<PptStepsState> };

function panelReducer(state: PptStepsState, action: PanelAction): PptStepsState {
  if (action.type === 'sync') return pptStepsState({ ...state, ...action.patch });
  return pptStepsReducer(state, action);
}

function fresh(bookTitle: string): PptStepsState {
  return pptStepsState({
    scope: { book_title: bookTitle, audience: '团队分享', pages: 12, focus_chapters: [] },
  });
}

const snapKey = (conversationId: string) => ['ppt', 'panel', conversationId] as const;

/** 《书名》大纲。书名为空时用分类回退名。标题最长 100 个码点，后缀留着。 */
function outlineEntryTitle(bookTitle: string): string {
  const name = bookTitle.trim() || readingTargetName(bookTitle);
  const head = '《';
  const tail = '》大纲';
  const room = ENTRY_TITLE_MAX - [...head].length - [...tail].length;
  return `${head}${[...name].slice(0, Math.max(0, room)).join('')}${tail}`;
}

/** 每页标题一行，要点各成一行。页与页之间空一行。 */
function outlineContent(pages: OutlinePage[]): string {
  return pages
    .map((page) => {
      const lines = [page.title];
      for (const point of page.points) {
        const text = point.trim();
        if (text) lines.push(`- ${text}`);
      }
      return lines.join('\n');
    })
    .join('\n\n');
}

function outlineSavable(outline: OutlinePage[]): boolean {
  return (
    outline.length >= 3 &&
    outline.length <= 30 &&
    outline.every(
      (page) =>
        page.title.trim().length > 0 &&
        page.points.length >= 2 &&
        page.points.length <= 5 &&
        page.points.every((point) => point.trim().length > 0),
    )
  );
}

function needsConfirm(err: unknown): boolean {
  return (
    err instanceof ApiError &&
    err.code === 'VALIDATION_ERROR' &&
    err.details.field === 'stale_flags' &&
    err.details.reason === 'needs_confirm'
  );
}

export function PptPanel({
  conversationId,
  bookTitle = '',
  pollMs,
}: {
  conversationId: string;
  bookTitle?: string;
  /** 测试可缩短轮询。默认与岗位卡相同。 */
  pollMs?: number;
}) {
  const qc = useQueryClient();
  const cached = qc.getQueryData<PptStepsState>(snapKey(conversationId));
  const [state, dispatch] = useReducer(panelReducer, cached ?? fresh(bookTitle));
  const [err, setErr] = useState<ApiError | null>(null);
  /** 非 ApiError 或大纲为空。ApiError 仍走上面的 err。 */
  const [fault, setFault] = useState<CopyKey | null>(null);
  /** 首次生成大纲进行中。重新生成仍在 OutlineStep。 */
  const [outlining, setOutlining] = useState(false);
  /** 大纲写入知识库进行中。ref 挡住同一次渲染里的连点。 */
  const [savingOutline, setSavingOutline] = useState(false);
  const savingOutlineRef = useRef(false);
  /** needs_confirm 后重挂生成步，撤掉点击时锁上的「生成中」。 */
  const [generateEpoch, setGenerateEpoch] = useState(0);
  const outliningRef = useRef(false);
  const toast = useToast();
  const kept = useRef(cached != null);
  const seeded = useRef(false);
  /** 用户已改范围/大纲/模板时，不要用随后到达的项目把这次操作盖掉。 */
  const touched = useRef(false);
  const pendingSave = useRef<PptUpdate | null>(null);
  const lock = useRef(false);
  /** 已为当前步上报过。同一步再渲染不改 step；严格模式重放同一 effect 时不再发。 */
  const entered = useRef<PptStep | null>(null);
  const quota = useQuota();
  const pptQuota = quota.item('ppt_daily');
  const me = useQuery({ queryKey: qk.me, queryFn: getMe, retry: false });
  const userId = me.data?.id ?? '';
  const created = useQuery({
    queryKey: ['ppt', 'create', conversationId, userId],
    queryFn: () => loadOrCreatePptProject(userId, conversationId),
    enabled: me.isFetched,
    staleTime: Infinity,
    retry: false,
  });
  const templates = useQuery({
    queryKey: ['ppt', 'templates'],
    queryFn: listTemplates,
    staleTime: Infinity,
    retry: false,
  });
  const templateLoadState =
    templates.status === 'pending' ? 'loading' : templates.status === 'error' ? 'failed' : 'ready';
  const projectId = created.data?.id ?? '';
  const polled = useQuery({
    queryKey: ['ppt', 'poll', projectId],
    queryFn: () => getProject(projectId),
    enabled: !!projectId && state.status === 'generating',
    staleTime: 0,
    retry: false,
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      if (status && status !== 'generating') return false;
      return pollMs ?? POLL_MS;
    },
  });

  useEffect(() => {
    qc.setQueryData(snapKey(conversationId), state);
  }, [conversationId, qc, state]);

  useEffect(() => {
    if (entered.current === state.step) return;
    entered.current = state.step;
    track('ppt_step_enter', { step: state.step });
  }, [state.step]);

  useEffect(() => {
    const project = created.data;
    if (!project || kept.current || seeded.current || touched.current) return;
    seeded.current = true;
    dispatch({ type: 'sync', patch: pptPanelFromProject(project) });
  }, [created.data]);

  useEffect(() => {
    if (state.status !== 'generating') return;
    const status = polled.data?.status;
    if (status === 'succeeded') dispatch({ type: 'generated' });
    else if (status === 'failed') dispatch({ type: 'sync', patch: { status: 'failed' } });
  }, [polled.data, state.status]);

  useEffect(() => {
    if (state.status !== 'generating') return;
    const timer = window.setTimeout(() => {
      dispatch({ type: 'sync', patch: { status: 'failed' } });
    }, 180_000);
    return () => window.clearTimeout(timer);
  }, [state.status]);

  useEffect(() => {
    const body = pendingSave.current;
    if (!projectId || !body) return;
    pendingSave.current = null;
    void savePptOutline(projectId, body).catch(() => undefined);
  }, [projectId]);

  const saveQuiet = (body: PptUpdate) => {
    touched.current = true;
    if (!projectId) {
      pendingSave.current = body;
      return;
    }
    pendingSave.current = null;
    void savePptOutline(projectId, body).catch(() => undefined);
  };

  const showCommonError = () => {
    setFault('common.error');
    toast(t('common.error'), 'common.error');
  };

  const run = async (task: () => Promise<void>) => {
    if (!projectId) return;
    if (lock.current) {
      // 连点不能无声返回。大纲进行中重复提示；其它步骤的锁不改文案。
      if (outliningRef.current) toast(t('ppt.outline_generating'), 'ppt.outline_generating');
      return;
    }
    lock.current = true;
    setErr(null);
    setFault(null);
    try {
      await task();
    } catch (e) {
      if (e instanceof ApiError) setErr(e);
      else showCommonError();
    } finally {
      lock.current = false;
    }
  };

  const makeOutline = () => {
    if (state.outline) {
      dispatch({ type: 'goto', step: 'outline' });
      return;
    }
    if (!projectId) return;
    const scope = state.scope;
    if (!lock.current) {
      outliningRef.current = true;
      setOutlining(true);
    }
    void run(async () => {
      try {
        await savePptOutline(projectId, { scope, step: 'scope' });
        const updated = await generateOutline(projectId);
        if (!updated.outline?.length) {
          showCommonError();
          return;
        }
        dispatch({
          type: 'sync',
          patch: { outline: updated.outline, stale_flags: updated.stale_flags },
        });
        dispatch({ type: 'goto', step: 'outline' });
      } finally {
        outliningRef.current = false;
        setOutlining(false);
      }
    });
  };

  const enterGenerate = () => {
    if (templateLoadState !== 'ready') return;
    const templateId =
      state.templateSelected && state.templateId ? state.templateId : PPT_TEMPLATE_DEFAULT_ID;
    void run(async () => {
      const saved = await savePptOutline(projectId, { template_id: templateId, step: 'template' });
      dispatch({
        type: 'sync',
        patch: {
          templateId,
          templateSelected: true,
          step: 'generate',
          status: 'draft',
          stale_flags: saved.stale_flags,
        },
      });
    });
  };

  const runGenerate = () => {
    if (!projectId || lock.current) {
      void run(async () => undefined);
      return;
    }
    const releaseHold = quota.holdOne('ppt_daily');
    void run(async () => {
      try {
        const res = await generate(projectId);
        dispatch({
          type: 'sync',
          patch: { status: res.status, generated: false, step: 'generate' },
        });
      } catch (e) {
        if (!needsConfirm(e)) throw e;
        dispatch({
          type: 'sync',
          patch: {
            status: 'draft',
            generated: false,
            step: 'generate',
            stale_flags: { outline: true, template: true, generate: true },
          },
        });
        setGenerateEpoch((n) => n + 1);
      } finally {
        releaseHold();
        void quota.refresh();
      }
    });
  };

  const saveOutline = () => {
    if (savingOutlineRef.current) return;
    const outline = state.outline;
    if (!outline?.length) {
      setFault('common.error');
      return;
    }
    savingOutlineRef.current = true;
    setSavingOutline(true);
    setErr(null);
    setFault(null);
    const pages = outline;
    void (async () => {
      try {
        const target = await resolveReadingTarget(bookTitle);
        await createEntry({
          space_id: target.space_id,
          category_id: target.category_id,
          title: outlineEntryTitle(bookTitle),
          content_md: outlineContent(pages),
          source_type: 'reading',
          status: 'active',
        });
        toast(
          t('reading.kb_saved', { 书名: readingTargetName(bookTitle), n: 1 }),
          'reading.kb_saved',
        );
        await Promise.all([
          qc.invalidateQueries({ queryKey: kqk.spaces }),
          qc.invalidateQueries({ queryKey: kqk.categories(target.space_id) }),
          qc.invalidateQueries({ queryKey: ['entries'] }),
        ]);
      } catch (e) {
        if (e instanceof ApiError) setErr(e);
        else setFault('common.error');
      } finally {
        savingOutlineRef.current = false;
        setSavingOutline(false);
      }
    })();
  };

  const pick = (step: PptStep) => {
    if (step === 'generate' && !state.generated) {
      if (state.step === 'template' || state.templateSelected) enterGenerate();
      return;
    }
    dispatch({ type: 'goto', step });
  };

  const marks = pptStepMarks(state);
  const done = state.step === 'generate' && state.generated && state.status === 'succeeded';
  const apiError = created.error instanceof ApiError ? created.error : null;
  const blockTemplateNext =
    templateLoadState === 'failed' ||
    (templateLoadState === 'loading' && state.step === 'template');

  return (
    <section
      data-testid="ppt-panel"
      data-step={marks.find((mark) => mark.step === state.step)?.n ?? 1}
      data-project={projectId || undefined}
      aria-label="制作 PPT"
      className="flex min-w-0 flex-col gap-3 p-4"
    >
      <ol data-testid="ppt-step-bar" aria-label="PPT 步骤" className="flex flex-wrap gap-2">
        {marks.map((mark) => (
          <li
            key={mark.step}
            data-step={mark.n}
            data-cell={mark.cell ?? undefined}
            data-copy-key={mark.copyKey ?? undefined}
          >
            <button
              type="button"
              className="min-h-11 px-3 text-xs text-ink disabled:opacity-50"
              disabled={mark.step === 'generate' && !state.generated && blockTemplateNext}
              aria-current={state.step === mark.step ? 'step' : undefined}
              onClick={() => pick(mark.step)}
            >
              {mark.n} {LABEL[mark.step]}
            </button>
          </li>
        ))}
      </ol>
      {marks.some((mark) => mark.copyKey) ? <ErrorText copyKey="ppt.stale" /> : null}
      {apiError ? <ErrorText error={apiError} ctx="ppt" /> : null}
      {err ? <ErrorText error={err} ctx="ppt" /> : null}
      {fault ? <ErrorText copyKey={fault} /> : null}
      {state.step === 'scope' ? (
        <ScopeFields
          key={state.scopeConfirmed ? 'set' : 'open'}
          scope={state.scope}
          locked={state.scopeConfirmed}
          onEdit={(next) => {
            dispatch({ type: 'editScope', scope: next });
            saveQuiet({ scope: next, step: 'scope' });
          }}
          onConfirm={(next) => {
            dispatch({ type: 'confirmScope', scope: next });
            saveQuiet({ scope: next, step: 'scope' });
          }}
          onNext={makeOutline}
          outlining={outlining}
        />
      ) : null}
      {state.step === 'outline' && state.outline ? (
        <OutlineStep
          outline={state.outline}
          onChange={(outline) => {
            dispatch({ type: 'sync', patch: { outline } });
            if (outlineSavable(outline)) saveQuiet({ outline, step: 'outline' });
          }}
          onNext={() => {
            const outline = state.outline;
            if (!outline) return;
            void run(async () => {
              const saved = await savePptOutline(projectId, { outline, step: 'outline' });
              dispatch({ type: 'sync', patch: { stale_flags: saved.stale_flags } });
              dispatch({ type: 'goto', step: 'template' });
            });
          }}
        />
      ) : null}
      {state.step === 'template' ? (
        <TemplateStep
          templates={templates.data ?? []}
          loadState={templateLoadState}
          onRetry={() => void templates.refetch()}
          value={state.templateSelected ? state.templateId : null}
          onSelect={(templateId) => {
            dispatch({ type: 'sync', patch: { templateId, templateSelected: true } });
            saveQuiet({ template_id: templateId, step: 'template' });
          }}
          onNext={enterGenerate}
        />
      ) : null}
      {state.step === 'generate' && !done ? (
        <GenerateStep
          key={generateEpoch}
          status={state.status}
          remaining={pptQuota?.remaining ?? 1}
          onGenerate={runGenerate}
        />
      ) : null}
      {done ? (
        <PptDonePage
          projectId={projectId}
          pages={state.outline?.length}
          downloadUrlExpiresAt={
            polled.data?.download_url_expires_at ??
            (state.generated ? created.data?.download_url_expires_at : undefined)
          }
          onRegenerate={runGenerate}
          onSaveOutline={saveOutline}
          savingOutline={savingOutline}
        />
      ) : null}
    </section>
  );
}

/** 确认前只改草稿。已确认后再改范围走 editScope，生成后由此标上 S22。 */
function ScopeFields({
  scope,
  locked,
  onEdit,
  onConfirm,
  onNext,
  outlining = false,
}: {
  scope: PptScope;
  locked: boolean;
  onEdit: (scope: PptScope) => void;
  onConfirm: (scope: PptScope) => void;
  onNext: () => void;
  outlining?: boolean;
}) {
  const [draft, setDraft] = useState(scope);
  const [confirmed, setConfirmed] = useState(locked);
  const dirty = useRef(false);
  useEffect(() => {
    if (!dirty.current) setDraft(scope);
  }, [scope]);
  return (
    <ScopeStep
      scope={draft}
      confirmed={confirmed}
      onChange={(next) => {
        dirty.current = true;
        setDraft(next);
        if (confirmed || locked) onEdit(next);
      }}
      onConfirm={() => {
        onConfirm(draft);
        setConfirmed(true);
      }}
      onEdit={() => setConfirmed(false)}
      onNext={onNext}
      outlining={outlining}
    />
  );
}
