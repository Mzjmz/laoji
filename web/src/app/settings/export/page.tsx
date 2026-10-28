import { ExportPanel } from '@/components/settings/ExportPanel';

export const metadata = { title: '数据导出 · 老己' };

/** 外壳在 settings/layout。本页只放导出面板。 */
export default function SettingsExportPage() {
  return <ExportPanel />;
}
