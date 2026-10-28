'use client';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/Button';
import { ErrorText } from '@/components/ui/ErrorText';
import { Input } from '@/components/ui/Input';
import { request } from '@/lib/api/client';
import { qk } from '@/lib/api/hooks';
import { getMe, type Profile } from '@/lib/auth/api';
import { NICKNAME_MAX, codePointLength } from '@/lib/code-point-length';

/** 设置 · 账号：昵称 1–20 个码点。超长只出红字，不发 PATCH。 */
export function NicknameForm() {
  const qc = useQueryClient();
  const me = useQuery({ queryKey: qk.me, queryFn: getMe, retry: false });
  const [draft, setDraft] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const value = draft ?? me.data?.nickname ?? '';
  const tooLong = codePointLength(value) > NICKNAME_MAX;

  const save = async () => {
    if (tooLong || pending) return;
    setPending(true);
    try {
      const next = await request<Profile>('patch', '/me', { body: { nickname: value } });
      const nickname = next.nickname ?? value;
      qc.setQueryData<Profile>(qk.me, (prev) =>
        prev ? { ...prev, nickname } : { ...next, nickname },
      );
      setDraft(null);
      // 顶栏和再次进入账号页都读 qk.me。先写入本次结果，再拉 GET /me 对齐服务端。
      await qc.invalidateQueries({ queryKey: qk.me });
    } catch {
      // 超长已在本地拦住。接口失败时保留输入。
    } finally {
      setPending(false);
    }
  };

  return (
    <form
      aria-label="账号"
      className="flex max-w-md flex-col gap-2"
      onSubmit={(e) => e.preventDefault()}
    >
      <label className="flex flex-col gap-1 text-xs text-fg-2">
        昵称
        <Input
          aria-label="昵称"
          maxLength={NICKNAME_MAX}
          value={value}
          aria-invalid={tooLong}
          onChange={(e) => setDraft(e.target.value)}
        />
      </label>
      {tooLong && <ErrorText copyKey="profile.nickname_too_long" />}
      <div>
        <Button
          type="button"
          data-testid="save-nickname"
          disabled={pending}
          onClick={() => void save()}
        >
          保存昵称
        </Button>
      </div>
    </form>
  );
}
