// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { render, within } from '@testing-library/react';
import { ErrorText } from '@/components/ui/ErrorText';
import { ApiError } from '@/lib/errors';

describe('ErrorText', () => {
  it('透传 data-cell，未传 data-copy-key 时用解析出的 key', () => {
    const { container } = render(
      <ErrorText copyKey="auth.code_wrong" vars={{ n: 4 }} data-cell="J26" />,
    );
    const el = within(container).getByRole('alert');
    expect(el.getAttribute('data-cell')).toBe('J26');
    expect(el.getAttribute('data-copy-key')).toBe('auth.code_wrong');
    expect(el.textContent).toBe('验证码错误，还可尝试 4 次');
  });

  it('error 分支默认 data-copy-key 为对照表解析出的 key', () => {
    const { container } = render(
      <ErrorText
        error={new ApiError(403, { code: 'RESUME_UPLOAD_DISABLED', message: '' })}
        ctx="prep"
        data-cell="J26"
      />,
    );
    const el = within(container).getByRole('alert');
    expect(el.getAttribute('data-cell')).toBe('J26');
    expect(el.getAttribute('data-copy-key')).toBe('prep.resume_upload_disabled');
  });

  it('调用方显式 data-copy-key 覆盖默认值', () => {
    const { container } = render(
      <ErrorText copyKey="auth.code_wrong" vars={{ n: 1 }} data-copy-key="caller.key" />,
    );
    expect(within(container).getByRole('alert').getAttribute('data-copy-key')).toBe('caller.key');
  });

  it('className 与默认 text-xs text-pink-deep 合并', () => {
    const { container } = render(
      <ErrorText copyKey="auth.code_wrong" vars={{ n: 1 }} className="mt-1 text-sm" />,
    );
    const cls = within(container).getByRole('alert').className;
    expect(cls).toContain('text-xs');
    expect(cls).toContain('text-pink-deep');
    expect(cls).toContain('mt-1');
    expect(cls).toContain('text-sm');
  });

  it('variant=body 用正文样式，不用行内红字', () => {
    const { container } = render(<ErrorText copyKey="auth.not_invited" variant="body" />);
    const el = within(container).getByRole('alert');
    expect(el.className).toContain('text-sm');
    expect(el.className).toContain('text-ink');
    expect(el.className).not.toContain('text-xs');
    expect(el.className).not.toContain('text-pink-deep');
    expect(el.getAttribute('data-copy-key')).toBe('auth.not_invited');
    expect(el.textContent).toContain('邀请名单');
  });

  it('variant=body 仍合并 className', () => {
    const { container } = render(
      <ErrorText copyKey="common.loading" variant="body" className="mt-4" />,
    );
    const cls = within(container).getByRole('alert').className;
    expect(cls).toContain('text-sm');
    expect(cls).toContain('text-ink');
    expect(cls).toContain('mt-4');
    expect(cls).not.toContain('text-pink-deep');
  });

  it('key 为空时返回 null', () => {
    const { container: copyNull } = render(<ErrorText copyKey={null} />);
    expect(copyNull.firstChild).toBeNull();
    const { container: copyUndef } = render(<ErrorText copyKey={undefined} />);
    expect(copyUndef.firstChild).toBeNull();
    const { container: errorNull } = render(<ErrorText error={null} />);
    expect(errorNull.firstChild).toBeNull();
    const { container: errorUndef } = render(<ErrorText error={undefined} />);
    expect(errorUndef.firstChild).toBeNull();
  });
});
