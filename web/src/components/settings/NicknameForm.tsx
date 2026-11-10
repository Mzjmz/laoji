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
import { ApiError } from '@/lib/errors';

/** 超长红字的 id。输入的 aria-describedby 指向它。 */
const NICKNAME_TOO_LONG_ID = 'nickname-too-long';

/**
 * 设置 · 账号：昵称 1–20 个码点。
 * 不设 maxLength：浏览器按 UTF-16 码元截断，第 21 个码点进不去。
 * 超长出红字并禁用保存，不发 PATCH。
 */
export function NicknameForm() {
  const qc = useQueryClient();
  const me = useQuery({ queryKey: qk.me, queryFn: getMe, retry: false });
  const [draft, setDraft] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [saveErr, setSaveErr] = useState<ApiError | 'other' | null>(null);
  const value = draft ?? me.data?.nickname ?? '';
  const tooLong = codePointLength(value) > NICKNAME_MAX;

  const save = async () => {
    if (tooLong || pending) return;
    setPending(true);
    setSaveErr(null);
    try {
      const next = await request<Profile>('patch', '/me', { body: { nickname: value } });
      const nickname = next.nickname ?? value;
      qc.setQueryData<Profile>(qk.me, (prev) =>
        prev ? { ...prev, nickname } : { ...next, nickname },
      );
      setDraft(null);
      // 顶栏和再次进入账号页都读 qk.me。先写入本次结果，再拉 GET /me 对齐服务端。
      await qc.invalidateQueries({ queryKey: qk.me });
    } catch (e) {
      // 超长已在本地拦住，不会进这里。失败保留输入，也不写 qk.me。
      setSaveErr(e instanceof ApiError ? e : 'other');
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
          value={value}
          aria-invalid={tooLong}
          aria-describedby={tooLong ? NICKNAME_TOO_LONG_ID : undefined}
          onChange={(e) => setDraft(e.target.value)}
        />
      </label>
      {tooLong && <ErrorText id={NICKNAME_TOO_LONG_ID} copyKey="profile.nickname_too_long" />}
      {!tooLong && saveErr === 'other' ? <ErrorText copyKey="common.error" /> : null}
      {!tooLong && saveErr instanceof ApiError ? <ErrorText error={saveErr} /> : null}
      <div>
        <Button
          type="button"
          data-testid="save-nickname"
          disabled={pending || tooLong}
          onClick={() => void save()}
        >
          保存昵称
        </Button>
      </div>
    </form>
  );
}
