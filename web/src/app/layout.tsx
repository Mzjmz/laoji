import type { ReactNode } from 'react';
import './globals.css';
import { isTrialBridge } from '@/server/config/local-trial';
import { Providers } from './providers';
export const metadata = { title: '老己' };
export default function RootLayout({ children }: { children: ReactNode }) {
  const trialBridge = isTrialBridge(process.env);
  return (
    <html lang="zh-CN">
      <body>
        <Providers trialBridge={trialBridge}>{children}</Providers>
      </body>
    </html>
  );
}
