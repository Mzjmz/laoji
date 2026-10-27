import type { components } from '@/api/generated/schema';
import { request } from '@/lib/api/client';

export type PptSignedUrl = components['schemas']['SignedUrl'];

/**
 * 现签 10 分钟下载链接。
 * 废弃的 GET /ppt/projects/{id}/download 不调用（openapi：一期不实现）。
 */
export function reissuePptDownloadLink(projectId: string): Promise<PptSignedUrl> {
  return request<PptSignedUrl>('post', '/ppt/projects/{projectId}/download-link', {
    params: { projectId },
  });
}

/** 打开这一次现签的 URL，随即从文档移除，页面上不留长期链接。 */
export function openPptSignedUrl(url: string): void {
  const a = document.createElement('a');
  a.href = url;
  a.rel = 'noopener';
  a.target = '_blank';
  document.body.appendChild(a);
  a.click();
  a.remove();
}
