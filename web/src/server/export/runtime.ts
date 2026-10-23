import 'server-only';
import type { ExportPorts } from './ports';

let override: ExportPorts | null = null;

/** 测试注入内存端口。生产不调用，resolve 时才建 service_role 客户端。 */
export function setExportPorts(ports: ExportPorts | null): void {
  override = ports;
}

export async function resolveExportPorts(): Promise<ExportPorts> {
  if (override) return override;
  const { supabaseExportPorts } = await import('./supabase');
  return supabaseExportPorts();
}
