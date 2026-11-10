'use client';
import { QueryClientProvider } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { makeQueryClient } from '@/lib/api/hooks';
import { onSessionExpired } from '@/lib/api/session';
import { loginHref } from '@/lib/auth/routes';
import { registerErrorSink } from '@/lib/errors';
import { t } from '@/lib/i18n';
import { API_MOCKING } from '@/lib/env';
import { track } from '@/lib/track';
import { TrialBridgeProvider } from '@/components/shell/trial-bridge';
import { ToastProvider, useToast } from '@/components/ui/Toast';

/** 把 toast / 跳登录接到 handleApiError 与 client 的 401 刷新失败。 */
function GlobalSinks() {
  const toast = useToast();
  const router = useRouter();
  useEffect(() => {
    const toLogin = () => {
      const pathname = window.location.pathname;
      const search = window.location.search;
      router.replace(loginHref(pathname + search));
    };
    registerErrorSink({ toast, toLogin });
    onSessionExpired(() => {
      toast(t('common.session_expired'), 'common.session_expired');
      toLogin();
    });
    return () => onSessionExpired(null);
  }, [toast, router]);
  return null;
}

export function Providers({
  children,
  trialBridge = false,
}: {
  children: ReactNode;
  trialBridge?: boolean;
}) {
  const [qc] = useState(makeQueryClient);
  const [ready, setReady] = useState(!API_MOCKING);
  useEffect(() => {
    if (!API_MOCKING) return;
    import('@/mocks/browser')
      .then(({ worker }) => worker.start({ onUnhandledRequest: 'bypass' }))
      .then(() => setReady(true));
  }, []);
  useEffect(() => {
    if (ready) track('page_view', { page: location.pathname });
  }, [ready]);
  if (!ready) return null;
  return (
    <TrialBridgeProvider value={trialBridge}>
      <QueryClientProvider client={qc}>
        <ToastProvider>
          <GlobalSinks />
          {children}
        </ToastProvider>
      </QueryClientProvider>
    </TrialBridgeProvider>
  );
}
