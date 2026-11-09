import { AboutPanel } from '@/components/settings/AboutPanel';

export const metadata = { title: '关于老己 · 老己' };

export default function SettingsAboutPage() {
  return <AboutPanel embeddingMock={process.env.EMBEDDING_PROVIDER === 'mock'} />;
}
