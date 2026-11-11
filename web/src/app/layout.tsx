import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import './globals.css';
import { PWA_THEME_COLOR } from '@/lib/pwa';
import { isTrialBridge } from '@/server/config/local-trial';
import { Providers } from './providers';

export const metadata: Metadata = {
  applicationName: '老己',
  title: '老己',
  manifest: '/manifest.webmanifest',
};

export const viewport: Viewport = {
  themeColor: PWA_THEME_COLOR,
};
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
