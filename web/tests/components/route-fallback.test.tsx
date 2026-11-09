// @vitest-environment jsdom
/** T84-04：error.tsx 接住抛错子组件；not-found / loading 走附录 F。页面不出现异常原文。 */
import { Component, type AnchorHTMLAttributes, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { COPY } from '@/lib/generated/error-map';

vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...rest
  }: { href: string; children?: ReactNode } & AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

import RouteError from '@/app/error';
import GlobalError from '@/app/global-error';
import NotFound from '@/app/not-found';
import Loading from '@/app/loading';

const SECRET = 't8404-secret-exception-text';
const DIGEST = 't8404-digest';

function Boom(): ReactNode {
  throw Object.assign(new Error(SECRET), { digest: DIGEST });
}

class Catcher extends Component<
  { reset: () => void; children: ReactNode },
  { error: (Error & { digest?: string }) | null }
> {
  state: { error: (Error & { digest?: string }) | null } = { error: null };
  static getDerivedStateFromError(error: Error & { digest?: string }) {
    return { error };
  }
  render() {
    if (this.state.error) return <RouteError error={this.state.error} reset={this.props.reset} />;
    return this.props.children;
  }
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('T84-04 路由级兜底', () => {
  it('抛错的子组件被 error.tsx 接住，显示 common.error，点重试调用 reset，页面没有异常原文', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const reset = vi.fn();
    render(
      <Catcher reset={reset}>
        <Boom />
      </Catcher>,
    );
    const alert = screen.getByRole('alert');
    expect(alert.getAttribute('data-copy-key')).toBe('common.error');
    expect(alert.textContent).toBe(COPY['common.error']);
    expect(document.body.textContent).not.toContain(SECRET);
    expect(spy.mock.calls.some((args) => args.length === 1 && args[0] === DIGEST)).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(reset).toHaveBeenCalledTimes(1);
  });

  it('global-error 使用最小 html 和 body，文案同 common.error，页面没有异常原文', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const reset = vi.fn();
    const error = Object.assign(new Error(SECRET), { digest: DIGEST });
    const markup = renderToStaticMarkup(<GlobalError error={error} reset={reset} />);
    expect(markup.startsWith('<html lang="zh-CN">')).toBe(true);
    expect(markup).toContain('<body>');
    expect(markup.endsWith('</body></html>')).toBe(true);
    expect(markup).toContain(`data-copy-key="common.error"`);
    expect(markup).toContain(COPY['common.error']);
    expect(markup).not.toContain(SECRET);
    render(<GlobalError error={error} reset={reset} />);
    expect(document.body.textContent).not.toContain(SECRET);
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(reset).toHaveBeenCalledTimes(1);
  });

  it('not-found 显示 common.not_found、xj-notfound 和回首页', () => {
    render(<NotFound />);
    const copy = screen.getByText(COPY['common.not_found']);
    expect(copy.getAttribute('data-copy-key')).toBe('common.not_found');
    const img = document.querySelector('img');
    expect(img?.getAttribute('src')).toBe('/assets/xj-notfound.png');
    expect(img?.getAttribute('data-pose')).toBe('notfound');
    expect(screen.getByRole('link', { name: '回首页' }).getAttribute('href')).toBe('/');
  });

  it('loading 显示 common.loading 和 xj-think', () => {
    render(<Loading />);
    const copy = screen.getByText(COPY['common.loading']);
    expect(copy.getAttribute('data-copy-key')).toBe('common.loading');
    const img = document.querySelector('img');
    expect(img?.getAttribute('src')).toBe('/assets/xj-think.png');
    expect(img?.getAttribute('data-pose')).toBe('think');
  });
});
