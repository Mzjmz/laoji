import type { Metadata } from 'next';
import { LegalPage } from '@/components/legal/LegalPage';
import { privacyDoc } from '@/content/legal/privacy';

export const metadata: Metadata = {
  title: '隐私政策（草案） · 老己',
  robots: { index: false, follow: false },
};

export default function PrivacyPage() {
  return <LegalPage doc={privacyDoc} />;
}
