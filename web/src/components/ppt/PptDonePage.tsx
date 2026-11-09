'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { ErrorText } from '@/components/ui/ErrorText';
import { ApiError, resolveError } from '@/lib/errors';
import type { CopyKey } from '@/lib/i18n';
import { openPptSignedUrl, reissuePptDownloadLink } from '@/lib/ppt/download-link';
import { touchTarget } from '@/lib/responsive';

const DAY_MS = 86_400_000;

const CELL = {
  'ppt.link_expired': 'P13 ④「生成 7 天后」',
  'ppt.file_deleted': 'P13 ④「文件已清理」',
  'ppt.link_limit': 'P13 ④「下载达上限」',
} as const;

type DownloadNotice = keyof typeof CELL;

function isDownloadNotice(key: CopyKey): key is DownloadNotice {
  return key in CELL;
}

/** 与服务端一致：缺截止时间或 now >= download_url_expires_at 则入口关闭。 */
function entryOpen(expiresAt: string | null | undefined, nowMs: number): boolean {
  if (!expiresAt) return false;
  const at = Date.parse(expiresAt);
  return Number.isFinite(at) && nowMs < at;
}

function daysLeft(expiresAt: string, nowMs: number): number {
  const at = Date.parse(expiresAt);
  return Math.max(1, Math.ceil((at - nowMs) / DAY_MS));
}

export type PptDonePageProps = {
  projectId: string;
  pages?: number;
  /** 用时，例如「2 分钟」。与页数一起显示为「N 页 · 用时 …」。 */
  elapsed?: string;
  /** 下载入口关闭时间。已过期则不显示下载。 */
  downloadUrlExpiresAt?: string | null;
  /** 重新生成由上层调用 generate（计 1 次 ppt_daily）。本页不发该请求。 */
  onRegenerate?: () => void;
  onSaveOutline?: () => void;
  /** 大纲正在写入知识库。按钮禁用，挡住连点。 */
  savingOutline?: boolean;
};

/** P13 ④ 生成完成。下载每次 POST download-link 现签，不缓存长期链接。 */
export function PptDonePage({
  projectId,
  pages,
  elapsed,
  downloadUrlExpiresAt,
  onRegenerate,
  onSaveOutline,
  savingOutline = false,
}: PptDonePageProps) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<CopyKey | null>(null);
  const nowMs = Date.now();
  const open = entryOpen(downloadUrlExpiresAt, nowMs) && notice !== 'ppt.link_expired';

  const download = () => {
    if (busy || !open || !projectId) return;
    setBusy(true);
    setNotice(null);
    void reissuePptDownloadLink(projectId)
      .then((signed) => {
        if (signed.url) openPptSignedUrl(signed.url);
      })
      .catch((e: unknown) => {
        if (!(e instanceof ApiError)) return;
        const key = resolveError(e, 'ppt').key;
        if (isDownloadNotice(key)) setNotice(key);
      })
      .finally(() => setBusy(false));
  };

  return (
    <section
      aria-label="PPT 已生成"
      data-ppt-step="4"
      className="flex flex-col gap-3 rounded-card bg-card p-4 shadow-card"
    >
      {pages != null && elapsed ? (
        <p className="text-sm text-ink">
          {pages} 页 · 用时 {elapsed}
        </p>
      ) : null}
      {open && downloadUrlExpiresAt ? (
        <>
          <p className="text-sm text-ink">
            文件保留 30 天 · 下载入口还剩 {daysLeft(downloadUrlExpiresAt, nowMs)} 天
          </p>
          <p className="text-xs text-fg-2">每次点击都会临时生成下载链接，不提供长期链接</p>
          <Button
            type="button"
            aria-label="下载 .pptx"
            className={touchTarget}
            disabled={busy}
            onClick={download}
          >
            下载
          </Button>
          {notice === 'ppt.file_deleted' || notice === 'ppt.link_limit' ? (
            <ErrorText copyKey={notice} data-cell={CELL[notice]} />
          ) : null}
        </>
      ) : (
        <ErrorText copyKey="ppt.link_expired" data-cell={CELL['ppt.link_expired']} />
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="secondary" className={touchTarget} onClick={onRegenerate}>
          重新生成
        </Button>
        <Button
          type="button"
          variant="secondary"
          className={touchTarget}
          disabled={savingOutline}
          aria-busy={savingOutline || undefined}
          onClick={() => {
            if (savingOutline) return;
            onSaveOutline?.();
          }}
        >
          大纲存入知识库
        </Button>
      </div>
    </section>
  );
}
