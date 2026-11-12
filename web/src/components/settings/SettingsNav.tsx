'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cn } from '@/lib/utils';
import { SETTINGS_NAV, isSettingsNavActive } from './nav';

export function SettingsNav() {
  const path = usePathname() ?? '';
  return (
    <nav aria-label="设置" className="flex w-full shrink-0 flex-col gap-1 lg:w-40">
      {SETTINGS_NAV.map((item) => {
        const on = isSettingsNavActive(path, item);
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={on ? 'page' : undefined}
            className={cn(
              'flex min-h-11 min-w-11 items-center rounded-card px-3 py-2 text-sm text-fg-2',
              on && 'bg-card text-ink shadow-card',
            )}
          >
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}
