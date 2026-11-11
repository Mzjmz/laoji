import type { Config } from 'tailwindcss';
/**
 * 设计 token 锁定（design-v7 :root，check41 规则）：
 * - 字号只有 12/14/16/28；圆角只有 16(--r) 与胶囊；颜色只用 token。
 * - theme 直接「替换」而非 extend：text-lg/xl、rounded-md(6px)/lg(8px)、任意默认色板都不会生成。
 */
const c = (v: string) => `var(--${v})`;
const colors = Object.fromEntries(
  [
    'bg',
    'card',
    'muted',
    'border',
    'ink',
    'fg-2',
    'fg-3',
    'primary',
    'primary-deep',
    'primary-soft',
    'primary-fg',
    'blue',
    'blue-deep',
    'blue-soft',
    'green',
    'green-deep',
    'green-soft',
    'orange',
    'orange-deep',
    'orange-soft',
    'pink',
    'pink-deep',
    'pink-soft',
  ].map((k) => [k, c(k)]),
);
export default {
  content: ['./src/**/*.{ts,tsx}'],
  theme: {
    colors: {
      transparent: 'transparent',
      current: 'currentColor',
      white: '#FFFFFF',
      black: '#000000',
      ...colors,
    },
    fontSize: {
      xs: ['12px', '1.5'],
      sm: ['14px', '1.6'],
      base: ['16px', '1.6'],
      title: ['28px', '1.3'],
    },
    borderRadius: {
      none: '0',
      DEFAULT: 'var(--r)',
      card: 'var(--r)',
      full: 'var(--pill)',
      pill: 'var(--pill)',
    },
    boxShadow: {
      none: 'none',
      card: c('shadow-card'),
      'emboss-card': c('emboss-card'),
      'emboss-chip': c('emboss-chip'),
      'emboss-raised': c('emboss-raised'),
      'emboss-pressed': c('emboss-pressed'),
      'emboss-primary': c('emboss-primary'),
      'emboss-primary-lg': c('emboss-primary-lg'),
      'ring-focus': c('ring-focus'),
      'rail-active': c('rail-active'),
    },
    fontFamily: { ui: c('font-ui'), num: c('font-num') },
    extend: {
      width: {
        58: 'var(--shell-nav-expanded)',
      },
      keyframes: {
        shake: {
          '0%,100%': { transform: 'translateX(0)' },
          '20%,60%': { transform: 'translateX(-4px)' },
          '40%,80%': { transform: 'translateX(4px)' },
        },
        'bead-hop': {
          '0%, 80%, 100%': { transform: 'none' },
          '40%': { transform: 'translateY(-3px)' },
        },
      },
      animation: {
        shake: 'shake 0.4s ease-in-out',
        'bead-hop': 'bead-hop 0.9s ease-in-out infinite',
      },
    },
  },
  plugins: [],
} satisfies Config;
