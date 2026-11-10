'use client';
/** P04/P06 共享状态：录入抽屉、AI 整理对比结果、新建空间弹窗（栏 2 和主区都能打开）。 */
import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import type { OrganizeBody, OrganizeResult } from '@/lib/knowledge/api';

export interface OrganizeSession {
  result: OrganizeResult;
  body: OrganizeBody;
  spaceId: string;
  categoryId?: string;
  /** 文本来源时的原文，用于「返回编辑原文」 */
  text?: string;
}
/** 打开抽屉时的预填。岗位卡和清单项不在这里，只用于埋点和回跳。 */
export interface DrawerPrefill {
  text?: string;
  spaceId?: string;
  categoryId?: string;
  /** 清单项上的目标分类。只有它属于最终空间时才选中。 */
  targetCategoryId?: string;
}
interface DrawerTarget {
  spaceId?: string;
  categoryId?: string;
  targetCategoryId?: string;
}
/** 关页后再开时，进行中或失败的整理。成功对比仍走 session。 */
export interface OrganizeRestore {
  phase: 'running' | 'failed';
  taskId: string;
  startedAt: string;
  errorKey?: string;
}
interface Composer {
  drawerOpen: boolean;
  drawerText: string;
  /** 本次打开带上的空间/分类。没有时抽屉仍用 use-kb-selection。 */
  drawerPrefill: DrawerTarget | null;
  /** 每次 openDrawer 加一。抽屉只在这个数变化时套用预填，避免打字时被冲掉。 */
  drawerEpoch: number;
  openDrawer: (textOrPrefill?: string | DrawerPrefill) => void;
  closeDrawer: () => void;
  session: OrganizeSession | null;
  setSession: (s: OrganizeSession | null) => void;
  /** 为真时录入抽屉展示整理结果，而不是空白表单。打开表单会清掉。 */
  resultInDrawer: boolean;
  setResultInDrawer: (v: boolean) => void;
  organizeRestore: OrganizeRestore | null;
  setOrganizeRestore: (v: OrganizeRestore | null) => void;
  createSpaceOpen: boolean;
  setCreateSpaceOpen: (v: boolean) => void;
}
const Ctx = createContext<Composer | null>(null);

function asPrefill(input?: string | DrawerPrefill): DrawerPrefill {
  if (typeof input === 'string' || input == null) return { text: input ?? '' };
  return input;
}

export function ComposerProvider({ children }: { children: ReactNode }) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerText, setDrawerText] = useState('');
  const [drawerPrefill, setDrawerPrefill] = useState<DrawerTarget | null>(null);
  const [drawerEpoch, setDrawerEpoch] = useState(0);
  const [session, setSession] = useState<OrganizeSession | null>(null);
  const [resultInDrawer, setResultInDrawer] = useState(false);
  const [organizeRestore, setOrganizeRestore] = useState<OrganizeRestore | null>(null);
  const [createSpaceOpen, setCreateSpaceOpen] = useState(false);
  const v = useMemo<Composer>(
    () => ({
      drawerOpen,
      drawerText,
      drawerPrefill,
      drawerEpoch,
      openDrawer: (input) => {
        const prefill = asPrefill(input);
        const spaceId = prefill.spaceId || undefined;
        const categoryId = prefill.categoryId || undefined;
        const targetCategoryId = prefill.targetCategoryId || undefined;
        setDrawerText(prefill.text ?? '');
        setDrawerPrefill(
          spaceId || categoryId || targetCategoryId
            ? { spaceId, categoryId, targetCategoryId }
            : null,
        );
        setDrawerEpoch((n) => n + 1);
        setOrganizeRestore(null);
        setResultInDrawer(false);
        setDrawerOpen(true);
      },
      closeDrawer: () => setDrawerOpen(false),
      session,
      setSession,
      resultInDrawer,
      setResultInDrawer,
      organizeRestore,
      setOrganizeRestore,
      createSpaceOpen,
      setCreateSpaceOpen,
    }),
    [
      drawerOpen,
      drawerText,
      drawerPrefill,
      drawerEpoch,
      session,
      resultInDrawer,
      organizeRestore,
      createSpaceOpen,
    ],
  );
  return <Ctx.Provider value={v}>{children}</Ctx.Provider>;
}

export function useComposer() {
  const c = useContext(Ctx);
  if (!c) throw new Error('useComposer 需在 ComposerProvider 内使用');
  return c;
}
