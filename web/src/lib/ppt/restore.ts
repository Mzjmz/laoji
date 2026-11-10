/** 刷新后按服务端项目恢复。门槛同 assertPptStep。生成中、失败仍停在生成步。 */
import { ApiError } from '@/lib/errors';
import { createProject, getProject, type PptProject } from '@/lib/ppt/api';
import { pptStepsState, type PptStep, type PptStepsState } from '@/lib/ppt/steps';

const DEFAULT_TEMPLATE = 'candy_purple';

export const pptProjectStorageKey = (userId: string, conversationId: string) =>
  `laoji:ppt-project:${userId}:${conversationId}`;

function local(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function readPptProjectId(userId: string, conversationId: string): string | null {
  if (!userId) return null;
  try {
    return local()?.getItem(pptProjectStorageKey(userId, conversationId)) ?? null;
  } catch {
    return null;
  }
}

export function writePptProjectId(userId: string, conversationId: string, projectId: string) {
  if (!userId || !projectId) return;
  try {
    local()?.setItem(pptProjectStorageKey(userId, conversationId), projectId);
  } catch {
    // 配额满或隐私模式：下次打开会新建
  }
}

export function clearPptProjectId(userId: string, conversationId: string) {
  if (!userId) return;
  try {
    local()?.removeItem(pptProjectStorageKey(userId, conversationId));
  } catch {
    // 忽略
  }
}

function outlined(project: PptProject): boolean {
  return (project.outline?.length ?? 0) > 0;
}

/** 未选时响应仍是糖果紫。进过模板步，或已离开 draft，才算选中。 */
function templateChosen(project: PptProject): boolean {
  if (project.status !== 'draft') return true;
  return (
    (project.step === 'template' || project.step === 'generate') && Boolean(project.template_id)
  );
}

function stepAllowed(project: PptProject, step: PptStep): boolean {
  if (step === 'outline') return outlined(project);
  if (step === 'template') return templateChosen(project);
  if (step === 'generate') return project.status === 'succeeded';
  return true;
}

function restoredStep(project: PptProject): PptStep {
  if (project.status === 'generating' || project.status === 'failed') return 'generate';
  if (stepAllowed(project, project.step)) return project.step;
  if (project.status === 'succeeded') return 'generate';
  if (templateChosen(project) && outlined(project)) return 'template';
  if (outlined(project)) return 'outline';
  return 'scope';
}

export function pptPanelFromProject(project: PptProject): PptStepsState {
  const step = restoredStep(project);
  const chapters = project.scope?.focus_chapters ?? [];
  const scope = project.scope;
  return pptStepsState({
    step,
    scopeConfirmed: step !== 'scope' || chapters.length > 0,
    scope: {
      book_title: scope?.book_title ?? '',
      audience: scope?.audience ?? '团队分享',
      pages: scope?.pages ?? 12,
      focus_chapters: [...chapters],
      ...(scope?.style !== undefined ? { style: scope.style } : {}),
    },
    outline: outlined(project) ? (project.outline ?? null) : null,
    templateId: project.template_id || DEFAULT_TEMPLATE,
    templateSelected: templateChosen(project),
    status: project.status,
    generated: project.status === 'succeeded',
    stale_flags: project.stale_flags,
  });
}

/** 记住的 id 遇到 404/403 就清掉再建。其它错误不新建。 */
export async function loadOrCreatePptProject(userId: string, conversationId: string) {
  const saved = readPptProjectId(userId, conversationId);
  if (saved) {
    try {
      const project = await getProject(saved);
      writePptProjectId(userId, conversationId, project.id);
      return project;
    } catch (error) {
      const missing = error instanceof ApiError && (error.status === 404 || error.status === 403);
      if (!missing) throw error;
      clearPptProjectId(userId, conversationId);
    }
  }
  const project = await createProject(conversationId);
  if (project.id) writePptProjectId(userId, conversationId, project.id);
  return project;
}
