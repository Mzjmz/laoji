import type { Metadata } from 'next';
import { LegalPage } from '@/components/legal/LegalPage';
import { termsDoc } from '@/content/legal/terms';

export const metadata: Metadata = {
  title: '用户协议（草案） · 老己',
  robots: { index: false, follow: false },
};

export default function TermsPage() {
  return <LegalPage doc={termsDoc} />;
}
