/** PPT 四步状态机。回退留数据；未确认不能进第 2 步；生成后改范围标 S22 / ppt.stale。 */
import type { components } from '@/api/generated/schema';
import type { CopyKey } from '@/lib/i18n';

export const PPT_STEPS = ['scope', 'outline', 'template', 'generate'] as const;
export type PptStep = components['schemas']['PptStep'];
export type PptScope = components['schemas']['PptScope'];
export type OutlinePage = components['schemas']['OutlinePage'];
export type PptStatus = components['schemas']['PptProject']['status'];

export const PPT_STALE_COPY_KEY = 'ppt.stale' as const satisfies CopyKey;
export const PPT_STALE_CELL = 'S22' as const;

export type PptStaleFlags = {
  outline?: boolean;
  template?: boolean;
  generate?: boolean;
};

export interface PptStepsState {
  step: PptStep;
  scopeConfirmed: boolean;
  scope: PptScope;
  outline: OutlinePage[] | null;
  templateId: string | null;
  templateSelected: boolean;
  status: PptStatus;
  generated: boolean;
  stale_flags: PptStaleFlags;
}

export type PptStepsAction =
  | { type: 'goto'; step: PptStep }
  | { type: 'back' }
  | { type: 'confirmScope'; scope: PptScope }
  | { type: 'editScope'; scope: PptScope }
  | { type: 'generated' };

export interface PptStepMark {
  step: PptStep;
  n: 1 | 2 | 3 | 4;
  cell: typeof PPT_STALE_CELL | null;
  copyKey: typeof PPT_STALE_COPY_KEY | null;
}

const STEP_N: Record<PptStep, 1 | 2 | 3 | 4> = {
  scope: 1,
  outline: 2,
  template: 3,
  generate: 4,
};

const PREVIOUS: Record<PptStep, PptStep> = {
  scope: 'scope',
  outline: 'scope',
  template: 'outline',
  generate: 'template',
};

const DEFAULT_SCOPE: PptScope = {
  book_title: '',
  audience: '团队分享',
  pages: 12,
  focus_chapters: [],
};

function copyPage(page: OutlinePage): OutlinePage {
  return { title: page.title, points: [...page.points] };
}

function copyScope(scope: PptScope): PptScope {
  const next: PptScope = {
    book_title: scope.book_title,
    audience: scope.audience,
    pages: scope.pages,
    focus_chapters: [...scope.focus_chapters],
  };
  if (scope.style !== undefined) next.style = scope.style;
  return next;
}

function sameScope(a: PptScope, b: PptScope): boolean {
  if (a.book_title !== b.book_title || a.audience !== b.audience || a.pages !== b.pages) {
    return false;
  }
  if ((a.style ?? null) !== (b.style ?? null)) return false;
  return (
    a.focus_chapters.length === b.focus_chapters.length &&
    a.focus_chapters.every((chapter, index) => chapter === b.focus_chapters[index])
  );
}

function copyFlags(flags: PptStaleFlags | undefined): PptStaleFlags {
  const next: PptStaleFlags = {};
  if (flags?.outline) next.outline = true;
  if (flags?.template) next.template = true;
  if (flags?.generate) next.generate = true;
  return next;
}

export function pptStepsState(partial: Partial<PptStepsState> = {}): PptStepsState {
  return {
    step: partial.step ?? 'scope',
    scopeConfirmed: partial.scopeConfirmed ?? false,
    scope: copyScope(partial.scope ?? DEFAULT_SCOPE),
    outline: partial.outline ? partial.outline.map(copyPage) : null,
    templateId: partial.templateId === undefined ? 'candy_purple' : partial.templateId,
    templateSelected: partial.templateSelected ?? false,
    status: partial.status ?? 'draft',
    generated: partial.generated ?? false,
    stale_flags: copyFlags(partial.stale_flags),
  };
}

function markStale(state: PptStepsState): PptStaleFlags {
  if (state.generated) return { outline: true, template: true, generate: true };
  const flags: PptStaleFlags = {};
  if (state.outline || state.stale_flags.outline) flags.outline = true;
  if (state.templateSelected || state.stale_flags.template) flags.template = true;
  return flags;
}

function commitScope(state: PptStepsState, patch: PptScope): PptStepsState {
  const scope = copyScope({ ...state.scope, ...patch, focus_chapters: patch.focus_chapters });
  const changed = !sameScope(state.scope, scope);
  if (!changed && state.scopeConfirmed) return state;
  const next: PptStepsState = { ...state, scope, scopeConfirmed: true };
  if (!changed) return next;
  return { ...next, stale_flags: markStale(state) };
}

function canEnter(state: PptStepsState, step: PptStep): boolean {
  if (step === 'scope') return true;
  if (!state.scopeConfirmed) return false;
  if (step === 'outline') return true;
  if (step === 'template') return state.outline !== null;
  return state.generated;
}

function finishGenerated(state: PptStepsState): PptStepsState {
  if (!state.scopeConfirmed || state.outline === null || !state.templateSelected) return state;
  if (state.stale_flags.outline || state.stale_flags.template) return state;
  if (
    state.generated &&
    state.step === 'generate' &&
    state.status === 'succeeded' &&
    !state.stale_flags.generate
  ) {
    return state;
  }
  const stale_flags: PptStaleFlags = {};
  if (state.stale_flags.outline) stale_flags.outline = true;
  if (state.stale_flags.template) stale_flags.template = true;
  return { ...state, step: 'generate', status: 'succeeded', generated: true, stale_flags };
}

export function pptStepsReducer(state: PptStepsState, action: PptStepsAction): PptStepsState {
  switch (action.type) {
    case 'goto':
      if (action.step === state.step || !canEnter(state, action.step)) return state;
      return { ...state, step: action.step };
    case 'back': {
      const step = PREVIOUS[state.step];
      if (step === state.step) return state;
      return { ...state, step };
    }
    case 'confirmScope':
    case 'editScope':
      return commitScope(state, action.scope);
    case 'generated':
      return finishGenerated(state);
    default:
      return action;
  }
}

export function pptStepMarks(state: PptStepsState): PptStepMark[] {
  return PPT_STEPS.map((step) => {
    const stale = step !== 'scope' && state.stale_flags[step] === true;
    return {
      step,
      n: STEP_N[step],
      cell: stale ? PPT_STALE_CELL : null,
      copyKey: stale ? PPT_STALE_COPY_KEY : null,
    };
  });
}
