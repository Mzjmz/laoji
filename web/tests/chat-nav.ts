/** UI 测试用的可变地址栏。replace/push 会通知已挂载的 useSearchParams。 */
import { useEffect, useState } from 'react';
import { vi } from 'vitest';

let search = new URLSearchParams();
const listeners = new Set<() => void>();

function apply(href: string) {
  const q = href.includes('?') ? href.slice(href.indexOf('?') + 1) : '';
  search = new URLSearchParams(q);
  listeners.forEach((fn) => fn());
}

export const nav = {
  pathname: '/chat',
  reset(qs = '') {
    search = new URLSearchParams(qs);
  },
  push: vi.fn((href: string) => apply(href)),
  replace: vi.fn((href: string) => apply(href)),
};

export function useNavSearch() {
  const [, bump] = useState(0);
  useEffect(() => {
    const fn = () => bump((n) => n + 1);
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  }, []);
  return search;
}
