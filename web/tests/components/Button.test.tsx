// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Button } from '@/components/ui/Button';
import { ErrorText } from '@/components/ui/ErrorText';
import { ApiError } from '@/lib/errors';

describe('公共组件', () => {
  it('Button 只用 token 类（胶囊圆角、14px、主色）', () => {
    render(<Button>开始</Button>);
    const cls = screen.getByRole('button', { name: '开始' }).className;
    expect(cls).toContain('rounded-pill');
    expect(cls).toContain('text-sm');
    expect(cls).toContain('bg-primary');
  });
  it('AC-09-48 ErrorText 渲染 RESUME_UPLOAD_DISABLED 文案（J26）', () => {
    render(
      <ErrorText
        error={new ApiError(403, { code: 'RESUME_UPLOAD_DISABLED', message: '' })}
        ctx="prep"
      />,
    );
    expect(screen.getByRole('alert').textContent).toBe(
      '简历上传暂时关闭了，可以先用 JD 和自述来分析。',
    );
  });
});
