import type { Metadata } from 'next';
import { ResumePrivacyView } from '@/components/help/ResumePrivacyView';

export const metadata: Metadata = { title: '简历隐私怎么处理 · 老己' };

/** PRD 路由 /help/resume-privacy，正文与 /help 同一篇。 */
export default function ResumePrivacyHelpPage() {
  return <ResumePrivacyView titleId="help-resume-privacy-title" />;
}
