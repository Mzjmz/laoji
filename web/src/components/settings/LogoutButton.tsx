'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { logout } from '@/lib/auth/api';

/**
 * F15 退出登录。先打开确认框：焦点在「取消」，Tab 只在框内循环，Esc 关闭并回到这个按钮。
 * 确认后 POST /auth/logout，清本地 laoji:draft 与 laoji:export-job 前缀和内存会话，再去 /login。
 * logout() 在接口失败时也会清本地；这里仍然离开设置页。
 * 这不是注销账号（AC-15-2：注销只有邮件说明，没有自助按钮）。
 * 框上只用页面已有的「退出登录」和确认框通用的「取消」，不新增句子。
 */
export function LogoutButton() {
  const router = useRouter();
  const busy = useRef(false);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);

  const close = () => {
    if (busy.current) return;
    setOpen(false);
  };

  const signOut = async () => {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    try {
      await logout();
    } catch {
      // 失败时 logout() 的 finally 已清草稿、导出任务前缀和 access token。
    }
    router.replace('/login');
  };

  return (
    <>
      <Button
        type="button"
        variant="secondary"
        className="mt-6"
        data-testid="settings-logout"
        disabled={pending}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        退出登录
      </Button>
      <Dialog
        open={open}
        onClose={close}
        title="退出登录"
        initialFocusRef={cancelRef}
        footer={
          <>
            <Button ref={cancelRef} type="button" variant="secondary" onClick={close}>
              取消
            </Button>
            <Button
              type="button"
              data-testid="settings-logout-confirm"
              disabled={pending}
              onClick={() => void signOut()}
            >
              退出登录
            </Button>
          </>
        }
      />
    </>
  );
}
