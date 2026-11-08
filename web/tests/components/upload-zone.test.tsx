// @vitest-environment jsdom
/**
 * T79-04：UploadZone 键盘与禁用态。
 * 聚焦后 Enter 或空格打开文件框一次，并且 defaultPrevented。
 * 禁用时按键和点击都不打开。拖入 .docx 或超过 10MB 只显示附录 F 错误，不调用 onFile。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MAX_UPLOAD_BYTES, UploadZone } from '@/components/ui/UploadZone';
import { t } from '@/lib/i18n';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function keydown(el: Element, key: string): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  fireEvent(el, event);
  return event;
}

function dropFile(el: Element, file: File) {
  const event = new Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'dataTransfer', { value: { files: [file] } });
  fireEvent(el, event);
}

function openSpy() {
  const zone = screen.getByRole('button');
  const input = screen.getByTestId('upload-input') as HTMLInputElement;
  const open = vi.spyOn(input, 'click').mockImplementation(() => {});
  return { zone, open };
}

describe('T79-04 UploadZone 键盘与禁用态', () => {
  it('聚焦后 Enter 或空格打开文件框一次且 defaultPrevented', () => {
    for (const key of ['Enter', ' ']) {
      cleanup();
      render(<UploadZone onFile={vi.fn()} />);
      const { zone, open } = openSpy();
      zone.focus();
      expect(document.activeElement).toBe(zone);
      const event = keydown(zone, key);
      expect(event.defaultPrevented).toBe(true);
      expect(open).toHaveBeenCalledTimes(1);
    }
  });

  it('禁用时按键和点击都不打开文件框', () => {
    render(<UploadZone onFile={vi.fn()} disabled />);
    const { zone, open } = openSpy();
    expect(zone.getAttribute('aria-disabled')).toBe('true');
    zone.focus();
    const enter = keydown(zone, 'Enter');
    const space = keydown(zone, ' ');
    fireEvent.click(zone);
    expect(enter.defaultPrevented).toBe(true);
    expect(space.defaultPrevented).toBe(true);
    expect(open).not.toHaveBeenCalled();
  });

  it('拖入 .docx 显示 upload.bad_type，不调用 onFile', () => {
    const onFile = vi.fn();
    render(<UploadZone onFile={onFile} />);
    dropFile(screen.getByRole('button'), new File(['x'], 'notes.docx'));
    const alert = screen.getByRole('alert');
    expect(alert.getAttribute('data-copy-key')).toBe('upload.bad_type');
    expect(alert.textContent).toBe(t('upload.bad_type', { ext: 'docx' }));
    expect(document.querySelector('[data-copy-key="upload.too_large"]')).toBeNull();
    expect(onFile).not.toHaveBeenCalled();
  });

  it('拖入超过 10MB 显示 upload.too_large，不调用 onFile', () => {
    const onFile = vi.fn();
    render(<UploadZone onFile={onFile} />);
    const file = new File(['%PDF-1.4'], 'big.pdf', { type: 'application/pdf' });
    Object.defineProperty(file, 'size', { value: MAX_UPLOAD_BYTES + 1 });
    expect(file.size).toBe(MAX_UPLOAD_BYTES + 1);
    dropFile(screen.getByRole('button'), file);
    const alert = screen.getByRole('alert');
    expect(alert.getAttribute('data-copy-key')).toBe('upload.too_large');
    expect(alert.textContent).toBe(t('upload.too_large'));
    expect(document.querySelector('[data-copy-key="upload.bad_type"]')).toBeNull();
    expect(onFile).not.toHaveBeenCalled();
  });
});
