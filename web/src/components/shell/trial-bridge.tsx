'use client';

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { t } from '@/lib/i18n';

const TrialBridgeContext = createContext(false);

/** 关闭只记在本标签页的 sessionStorage。新开会话会再出现。 */
export const TRIAL_BRIDGE_NOTICE_KEY = 'laoji.trial.bridge_notice';

export function TrialBridgeProvider({ value, children }: { value: boolean; children: ReactNode }) {
  return <TrialBridgeContext.Provider value={value}>{children}</TrialBridgeContext.Provider>;
}

export function useTrialBridge(): boolean {
  return useContext(TrialBridgeContext);
}

function dismissed(): boolean {
  try {
    return sessionStorage.getItem(TRIAL_BRIDGE_NOTICE_KEY) === '1';
  } catch {
    return false;
  }
}

/** 外壳顶部提示。trialBridge 为 false 时不渲染。 */
export function TrialBridgeNotice() {
  const trialBridge = useTrialBridge();
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    setVisible(trialBridge && !dismissed());
  }, [trialBridge]);

  if (!visible) return null;

  return (
    <div
      role="status"
      data-testid="trial-bridge-notice"
      className="flex min-w-0 items-start gap-3 bg-orange-soft px-6 py-2 text-sm text-orange-deep"
    >
      <p data-copy-key="trial.bridge_notice" className="min-w-0 flex-1 py-2">
        {t('trial.bridge_notice')}
      </p>
      <button
        type="button"
        aria-label="关闭"
        onClick={() => {
          try {
            sessionStorage.setItem(TRIAL_BRIDGE_NOTICE_KEY, '1');
          } catch {
            // 写不进去时这次仍关掉。
          }
          setVisible(false);
        }}
        className="inline-flex h-11 w-11 shrink-0 items-center justify-center text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
      >
        ✕
      </button>
    </div>
  );
}
