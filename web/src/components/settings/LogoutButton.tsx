'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/Button';
import { logout } from '@/lib/auth/api';

/**
 * F15 退出登录。POST /auth/logout，清本地 laoji:draft 前缀和内存会话，再去 /login。
 * logout() 在接口失败时也会清本地；这里仍然离开设置页。
 * 这不是注销账号（AC-15-2：注销只有邮件说明，没有自助按钮）。
 */
export function LogoutButton() {
  const router = useRouter();
  const busy = useRef(false);
  const [pending, setPending] = useState(false);

  const signOut = async () => {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    try {
      await logout();
    } catch {
      // 失败时 logout() 的 finally 已清草稿前缀和 access token。
    }
    router.replace('/login');
  };

  return (
    <Button
      type="button"
      variant="secondary"
      className="mt-6"
      data-testid="settings-logout"
      disabled={pending}
      onClick={() => void signOut()}
    >
      退出登录
    </Button>
  );
}
