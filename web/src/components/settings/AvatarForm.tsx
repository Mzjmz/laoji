'use client';

import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ErrorText } from '@/components/ui/ErrorText';
import { UploadZone } from '@/components/ui/UploadZone';
import { request } from '@/lib/api/client';
import { qk } from '@/lib/api/hooks';
import { getMe, type Profile } from '@/lib/auth/api';
import { ApiError } from '@/lib/errors';

/** jpg/png ≤2MB。与服务端 AVATAR_MAX_BYTES、openapi 2097152 字节一致。超过才拒绝。 */
export const AVATAR_MAX_BYTES = 2 * 1024 * 1024;

const ACCEPT = ['jpg', 'jpeg', 'png'];

type UploadedAvatar = { avatar_file_id?: string; avatar_url?: string };

export interface AvatarFormProps {
  /** 当前签名 URL。不传则用 GET /me 的 avatar_url。 */
  avatarUrl?: string | null;
  /** 无头像时的首字。不传则用昵称或邮箱。 */
  fallbackText?: string | null;
  /** 绑定成功后的签名 URL。绑定完成前不会调用。 */
  onUploaded?: (avatarUrl: string) => void;
}

/**
 * 设置页头像（AC-15-1）。复用 UploadZone 选文件。
 * 超过 2MB 只出 profile.avatar_too_large，不请求。
 * 否则 POST /me/avatar，再 PATCH /me 绑定 avatar_file_id。成功前不换旧头像。
 */
export function AvatarForm({ avatarUrl, fallbackText, onUploaded }: AvatarFormProps) {
  const qc = useQueryClient();
  const me = useQuery({ queryKey: qk.me, queryFn: getMe, retry: false });
  const [uploadedUrl, setUploadedUrl] = useState<string | null>(null);
  const [localKey, setLocalKey] = useState<'profile.avatar_too_large' | null>(null);
  const [apiError, setApiError] = useState<ApiError | null>(null);
  const [otherErr, setOtherErr] = useState(false);
  const [pending, setPending] = useState(false);

  const shown = uploadedUrl ?? avatarUrl ?? me.data?.avatar_url ?? null;
  const initialSource = fallbackText ?? me.data?.nickname ?? me.data?.email ?? '';
  const initial = [...initialSource][0] ?? '己';

  async function send(file: File) {
    setPending(true);
    try {
      const body = new FormData();
      body.set('file', file);
      const uploaded = await request<UploadedAvatar>('post', '/me/avatar', { body });
      const fileId = uploaded.avatar_file_id;
      if (!fileId) return;
      const next = await request<Profile>('patch', '/me', { body: { avatar_file_id: fileId } });
      const url = next.avatar_url || uploaded.avatar_url;
      if (!url) return;
      setUploadedUrl(url);
      onUploaded?.(url);
      qc.setQueryData<Profile>(qk.me, (prev) =>
        prev
          ? { ...prev, avatar_file_id: fileId, avatar_url: url }
          : { ...next, avatar_file_id: fileId, avatar_url: url },
      );
    } catch (e) {
      // 本接口的 413 只有「超过 2MB」。对照表 details 不全时也不要落到 upload.too_large。
      if (e instanceof ApiError && e.status === 413) setLocalKey('profile.avatar_too_large');
      else if (e instanceof ApiError) setApiError(e);
      else {
        setLocalKey(null);
        setApiError(null);
        setOtherErr(true);
      }
    } finally {
      setPending(false);
    }
  }

  const onFile = (file: File) => {
    if (pending) return;
    if (file.size > AVATAR_MAX_BYTES) {
      setLocalKey('profile.avatar_too_large');
      setApiError(null);
      setOtherErr(false);
      return;
    }
    setLocalKey(null);
    setApiError(null);
    setOtherErr(false);
    void send(file);
  };

  return (
    <section aria-label="头像" className="mt-4 flex max-w-md flex-col gap-2">
      {shown ? (
        // eslint-disable-next-line @next/next/no-img-element -- 签名 URL，域名不进 next/image
        <img
          src={shown}
          alt="头像"
          width={56}
          height={56}
          data-testid="settings-avatar"
          className="h-14 w-14 rounded-pill object-cover"
        />
      ) : (
        <span
          data-testid="settings-avatar-fallback"
          className="flex h-14 w-14 items-center justify-center rounded-pill bg-primary-soft text-lg text-primary-deep"
        >
          {initial}
        </span>
      )}
      <UploadZone
        accept={ACCEPT}
        hint="jpg / png，不超过 2MB"
        disabled={pending}
        onFile={onFile}
        tooLargeKey="profile.avatar_too_large"
      />
      {localKey ? <ErrorText copyKey={localKey} /> : null}
      {apiError ? <ErrorText error={apiError} /> : null}
      {otherErr ? <ErrorText copyKey="common.error" /> : null}
    </section>
  );
}
