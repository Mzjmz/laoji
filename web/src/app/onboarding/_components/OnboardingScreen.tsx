'use client';
/** P03 首次引导（P03-onboarding / P03-onboarding-none；S28）。只放 mini，不放 wave 大图（PRD §2.5）。 */
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/Button';
import { useToast } from '@/components/ui/Toast';
import { RoleArt } from '@/components/ui/Xiaoji';
import { ApiError, fillCopy, handleApiError } from '@/lib/errors';
import { completeOnboarding, type RoleKey } from '@/lib/auth/api';
import {
  canConfirm,
  categoryCount,
  confirmLabel,
  roleOptions,
  toggleRole,
} from '@/lib/auth/onboarding';
import { ROUTES } from '@/lib/auth/routes';
import { track } from '@/lib/track';

/** RoleArt 资产是 role-dev，岗位 key 是 data_dev。 */
const ROLE_ART = {
  bigdata: 'bigdata',
  data_dev: 'dev',
  dw: 'dw',
} as const satisfies Record<RoleKey, 'bigdata' | 'dev' | 'dw'>;

export function OnboardingScreen() {
  const router = useRouter();
  const toast = useToast();
  const [sel, setSel] = useState<RoleKey[]>([]);
  const [busy, setBusy] = useState(false);

  const submit = async (roles: RoleKey[]) => {
    setBusy(true);
    try {
      await completeOnboarding(roles);
      track('onboarding_complete', { roles, skipped: roles.length === 0 });
      router.replace(ROUTES.knowledge);
    } catch (e) {
      // 409 STATE_CONFLICT = 已完成引导（如重复提交 / 另一端已完成）→ 直接进知识库
      if (e instanceof ApiError && e.code === 'STATE_CONFLICT') {
        router.replace(ROUTES.knowledge);
        return;
      }
      // 401：client refresh 失败已 notifySessionExpired，全局 toast 并回登录
      if (e instanceof ApiError && (e.status === 401 || e.code === 'UNAUTHORIZED')) return;
      const r = handleApiError(e);
      toast(r.text, r.key);
    } finally {
      setBusy(false);
    }
  };

  const ok = canConfirm(sel);
  return (
    <main
      data-page="P03"
      className="flex min-h-screen w-full min-w-0 flex-col items-center justify-center overflow-x-hidden bg-bg px-4 py-8"
    >
      <section className="w-full min-w-0 max-w-3xl rounded-card bg-card p-6 shadow-card">
        <span
          data-role="mini"
          aria-hidden
          className="inline-block h-8 w-8 rounded-pill bg-primary-soft"
        />
        <h1 className="mt-2 break-words text-title font-num text-ink">嗨，先选一下你的目标岗位</h1>
        <p className="mt-2 break-words text-sm text-fg-2">
          可多选。老己会为每个岗位建好空间和默认分类，之后随时能改。
        </p>
        <ul className="mt-6 grid w-full min-w-0 grid-cols-1 gap-4 sm:grid-cols-3">
          {roleOptions().map((r) => {
            const on = sel.includes(r.key);
            return (
              <li key={r.key}>
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={on}
                  data-role-key={r.key}
                  onClick={() => setSel((s) => toggleRole(s, r.key))}
                  className={`flex min-h-11 w-full min-w-0 flex-col items-start gap-2 break-words rounded-card p-4 text-left ${on ? 'bg-primary-soft shadow-emboss-primary' : 'bg-muted shadow-emboss-raised'}`}
                >
                  <RoleArt role={ROLE_ART[r.key]} />
                  <span className="text-base text-ink">{r.name}</span>
                  <span className="text-xs text-fg-3">{r.subtitle}</span>
                  <span className="text-xs text-fg-2">
                    {on ? '已选 · ' : ''}生成空间 + {categoryCount(r)} 个默认分类
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        <div className="mt-6 flex flex-col items-center gap-2">
          <Button
            data-testid="onboarding-confirm"
            size="lg"
            className="w-full max-w-full"
            disabled={!ok || busy}
            onClick={() => void submit(sel)}
          >
            {confirmLabel(sel)}
          </Button>
          {!ok && (
            <p
              role="alert"
              data-copy-key="onboarding.need_role"
              data-cell="S28"
              className="text-xs text-fg-3"
            >
              {fillCopy('onboarding.need_role')}
            </p>
          )}
          <Button
            data-testid="onboarding-skip"
            variant="ghost"
            className="min-h-11"
            disabled={busy}
            onClick={() => void submit([])}
          >
            跳过
          </Button>
        </div>
        <p className="mt-4 break-words text-xs text-fg-3">
          跳过后只保留系统自带的「读书」空间，知识库显示空态；之后登录不再出现此页
        </p>
      </section>
    </main>
  );
}
