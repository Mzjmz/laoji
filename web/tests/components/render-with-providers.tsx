import { type ReactElement, type ReactNode } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { render, type RenderOptions } from '@testing-library/react';
import { makeQueryClient } from '@/lib/api/hooks';
import { ToastProvider } from '@/components/ui/Toast';

/** 登录 / 引导组件测试：usePublicConfig 需要 QueryClient，useToast 需要 ToastProvider。 */
export function renderWithProviders(ui: ReactElement, options?: Omit<RenderOptions, 'wrapper'>) {
  const client = makeQueryClient();
  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={client}>
        <ToastProvider>{children}</ToastProvider>
      </QueryClientProvider>
    );
  }
  return render(ui, { ...options, wrapper: Wrapper });
}
