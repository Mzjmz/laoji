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
interface Composer {
  drawerOpen: boolean;
  drawerText: string;
  openDrawer: (text?: string) => void;
  closeDrawer: () => void;
  session: OrganizeSession | null;
  setSession: (s: OrganizeSession | null) => void;
  createSpaceOpen: boolean;
  setCreateSpaceOpen: (v: boolean) => void;
}
const Ctx = createContext<Composer | null>(null);

export function ComposerProvider({ children }: { children: ReactNode }) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerText, setDrawerText] = useState('');
  const [session, setSession] = useState<OrganizeSession | null>(null);
  const [createSpaceOpen, setCreateSpaceOpen] = useState(false);
  const v = useMemo<Composer>(
    () => ({
      drawerOpen,
      drawerText,
      openDrawer: (text = '') => {
        setDrawerText(text);
        setDrawerOpen(true);
      },
      closeDrawer: () => setDrawerOpen(false),
      session,
      setSession,
      createSpaceOpen,
      setCreateSpaceOpen,
    }),
    [drawerOpen, drawerText, session, createSpaceOpen],
  );
  return <Ctx.Provider value={v}>{children}</Ctx.Provider>;
}

export function useComposer() {
  const c = useContext(Ctx);
  if (!c) throw new Error('useComposer 需在 ComposerProvider 内使用');
  return c;
}
