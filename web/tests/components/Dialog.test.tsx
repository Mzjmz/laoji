// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { useRef } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { Dialog } from '@/components/ui/Dialog';
import { Textarea } from '@/components/ui/Input';
import { XiaojiMini, XiaojiPose } from '@/components/ui/Xiaoji';
import { ErrorText } from '@/components/ui/ErrorText';
import { precheckFile } from '@/components/ui/UploadZone';

function Confirm({ onClose }: { onClose: () => void }) {
  const cancel = useRef<HTMLButtonElement>(null);
  return (
    <Dialog
      open
      onClose={onClose}
      title="重新生成这张卡？"
      initialFocusRef={cancel}
      footer={
        <>
          <button ref={cancel}>取消</button>
          <button>确认重新生成</button>
        </>
      }
    />
  );
}
describe('Dialog', () => {
  it('焦点落安全按钮、Tab 循环、Esc 关闭', () => {
    const onClose = vi.fn();
    render(<Confirm onClose={onClose} />);
    expect(document.activeElement?.textContent).toBe('取消');
    screen.getByText('确认重新生成').focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement?.textContent).toBe('取消');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });
});
describe('其他公共组件', () => {
  it('AC-V-1 mini 用 data-role 不带 data-pose；pose 带 data-pose 与对应资产', () => {
    render(
      <>
        <XiaojiMini />
        <XiaojiPose pose="notfound" />
      </>,
    );
    const [mini, pose] = screen.getAllByRole('img');
    expect(mini.getAttribute('data-role')).toBe('mini');
    expect(mini.hasAttribute('data-pose')).toBe(false);
    expect(pose.getAttribute('data-pose')).toBe('notfound');
    expect(pose.getAttribute('src')).toBe('/assets/xj-notfound.png');
  });
  it('Textarea 字数计数', () => {
    render(<Textarea maxCount={500} defaultValue="abc" />);
    expect(screen.getByTestId('char-count').textContent).toBe('3/500');
  });
  it('ErrorText 接 copyKey + vars', () => {
    render(<ErrorText copyKey="auth.code_wrong" vars={{ n: 4 }} />);
    expect(screen.getByRole('alert').textContent).toBe('验证码错误，还可尝试 4 次');
  });
  it('UploadZone 前置校验类型与 10MB', () => {
    expect(precheckFile(new File(['x'], 'a.docx'), ['pdf'])).toEqual({
      key: 'upload.bad_type',
      vars: { ext: 'docx' },
    });
    const big = new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'a.pdf');
    expect(precheckFile(big, ['pdf'])?.key).toBe('upload.too_large');
  });
});
