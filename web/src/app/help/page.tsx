import type { Metadata } from 'next';
import { ResumePrivacyView } from '@/components/help/ResumePrivacyView';

export const metadata: Metadata = { title: '简历隐私怎么处理 · 老己' };

/** 上传弹窗「了解更多」和登录页「帮助」都进这里。 */
export default function HelpPage() {
  return <ResumePrivacyView titleId="help-title" />;
}
