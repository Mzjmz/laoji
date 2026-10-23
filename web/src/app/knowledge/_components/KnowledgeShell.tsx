'use client';
/** 知识库外壳：用 FE-A AppShell，只填栏 2（SpaceNav）和主区；右栏问老己归 FE-4。 */
import type { ReactNode } from 'react';
import { AppShell } from '@/components/shell/AppShell';
import { SpaceNav } from './SpaceNav';

export function KnowledgeShell({ children }: { children: ReactNode }) {
  return <AppShell secondary={<SpaceNav />}>{children}</AppShell>;
}
