import { type ReactElement, type ReactNode } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { render, type RenderOptions } from '@testing-library/react';
import { makeQueryClient } from '@/lib/api/hooks';
import { ToastProvider } from '@/components/ui/Toast';

/** 登录 / 引导组件测试：usePublicConfig 需要 QueryClient，useToast 需要 ToastProvider。 */
export function renderWithProviders(ui: ReactElement, options?: Omit<RenderOptions, 'wrapper'>) {
  const client = makeQueryClient();
  // 测试里关掉查询重试，失败态立即可见（生产仍按 makeQueryClient 默认）
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } });
  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={client}>
        <ToastProvider>{children}</ToastProvider>
      </QueryClientProvider>
    );
  }
  return render(ui, { ...options, wrapper: Wrapper });
}
