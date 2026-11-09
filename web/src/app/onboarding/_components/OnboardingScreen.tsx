'use client';
/**
 * P03 首次引导（P03-onboarding / P03-onboarding-none；S28）。只放 mini，不放 wave 大图（PRD §2.5）。
 * 岗位模板是 role-templates.json 常量，没有模板请求。提交失败走 common.load_failed，主按钮保持不可用。
 */
import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/Button';
import { useToast } from '@/components/ui/Toast';
import { RoleArt } from '@/components/ui/Xiaoji';
import { qk } from '@/lib/api/hooks';
import { ApiError, fillCopy, handleApiError } from '@/lib/errors';
import { completeOnboarding, type Profile, type RoleKey } from '@/lib/auth/api';
import {
  canConfirm,
  categoryCount,
  confirmLabel,
  roleOptions,
  toggleRole,
} from '@/lib/auth/onboarding';
import { ROUTES } from '@/lib/auth/routes';
import { t } from '@/lib/i18n';
import { track } from '@/lib/track';

/** 内描边。main 的 overflow-x-hidden 会裁掉向外的焦点环。 */
const focusRing =
  'focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary focus-visible:-outline-offset-2';

const HEADING_ID = 'onboarding-heading';
const CHOICES_ID = 'onboarding-choices';
const NEED_ROLE_ID = 'onboarding-need-role';

/** RoleArt 资产是 role-dev，岗位 key 是 data_dev。 */
const ROLE_ART = {
  bigdata: 'bigdata',
  data_dev: 'dev',
  dw: 'dw',
} as const satisfies Record<RoleKey, 'bigdata' | 'dev' | 'dw'>;

/** 5xx 或断网才算提交数据没加载出来。401 / 409 仍走原来的会话和已完成分支。 */
function isSubmitLoadFailure(e: unknown): boolean {
  if (!(e instanceof ApiError)) return true;
  return e.status >= 500;
}

export function OnboardingScreen() {
  const router = useRouter();
  const qc = useQueryClient();
  const toast = useToast();
  const [sel, setSel] = useState<RoleKey[]>([]);
  const [phase, setPhase] = useState<'idle' | 'loading' | 'failed'>('idle');
  const attemptRef = useRef<RoleKey[]>([]);

  const submit = async (roles: RoleKey[]) => {
    attemptRef.current = roles;
    setPhase('loading');
    // qk.me 缓存 30s。先到过 /knowledge 时里面仍是 onboarded:false，不改的话守卫会送回本页。
    const rememberOnboarded = () => {
      qc.setQueryData<Profile>(qk.me, (prev) =>
        prev ? { ...prev, onboarded: true, target_roles: [...roles] } : prev,
      );
    };
    try {
      await completeOnboarding(roles);
      track('onboarding_complete', { roles, skipped: roles.length === 0 });
      setPhase('idle');
      rememberOnboarded();
      router.replace(ROUTES.knowledge);
    } catch (e) {
      // 409 STATE_CONFLICT = 已完成引导（如重复提交 / 另一端已完成）→ 直接进知识库
      if (e instanceof ApiError && e.code === 'STATE_CONFLICT') {
        setPhase('idle');
        rememberOnboarded();
        router.replace(ROUTES.knowledge);
        return;
      }
      // 401：client refresh 失败已 notifySessionExpired，全局 toast 并回登录
      if (e instanceof ApiError && (e.status === 401 || e.code === 'UNAUTHORIZED')) {
        setPhase('idle');
        return;
      }
      if (isSubmitLoadFailure(e)) {
        setPhase('failed');
        return;
      }
      setPhase('idle');
      const r = handleApiError(e);
      toast(r.text, r.key);
    }
  };

  const ok = canConfirm(sel);
  const pending = phase !== 'idle';
  return (
    <main
      data-page="P03"
      aria-labelledby={HEADING_ID}
      className="flex min-h-screen w-full min-w-0 flex-col items-center justify-center overflow-x-hidden bg-bg px-4 py-8"
    >
      <section className="w-full min-w-0 max-w-3xl rounded-card bg-card p-6 shadow-card">
        <span
          data-role="mini"
          aria-hidden
          className="inline-block h-8 w-8 rounded-pill bg-primary-soft"
        />
        <h1 id={HEADING_ID} className="mt-2 break-words text-title font-num text-ink">
          嗨，先选一下你的目标岗位
        </h1>
        <p id={CHOICES_ID} className="mt-2 break-words text-sm text-fg-2">
          可多选。老己会为每个岗位建好空间和默认分类，之后随时能改。
        </p>
        <div role="group" aria-labelledby={CHOICES_ID}>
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
                    className={`flex min-h-11 w-full min-w-0 flex-col items-start gap-2 break-words rounded-card p-4 text-left ${focusRing} ${on ? 'bg-primary-soft shadow-emboss-primary' : 'bg-muted shadow-emboss-raised'}`}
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
        </div>
        <div className="mt-6 flex flex-col items-center gap-2">
          {phase === 'loading' ? (
            <p
              data-copy-key="common.loading"
              data-cell="S29"
              data-testid="onboarding-loading"
              aria-busy="true"
              className="text-sm text-fg-3"
            >
              {t('common.loading')}
            </p>
          ) : null}
          {phase === 'failed' ? (
            <div
              role="alert"
              data-cell="S29"
              data-testid="onboarding-load-failed"
              className="flex items-center gap-2"
            >
              <span data-copy-key="common.load_failed" className="text-sm text-fg-2">
                {t('common.load_failed')}
              </span>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => void submit(attemptRef.current)}
              >
                重试
              </Button>
            </div>
          ) : null}
          <Button
            data-testid="onboarding-confirm"
            size="lg"
            className="w-full max-w-full"
            disabled={!ok || pending}
            aria-disabled={!ok || pending ? true : undefined}
            aria-describedby={!ok ? NEED_ROLE_ID : undefined}
            onClick={() => void submit(sel)}
          >
            {confirmLabel(sel)}
          </Button>
          {!ok && (
            <p
              id={NEED_ROLE_ID}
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
            disabled={phase === 'loading'}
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
