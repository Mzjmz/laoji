/** UI-designer rules (2026-10-24). C13a asserts structure; C13b reuses sizes/radii. */

export const ALLOWED_FONT_SIZES_PX = [12, 14, 16, 28] as const;

/** Card / control radius is 16px (token --r). */
export const ALLOWED_RADIUS_PX = [16] as const;

/**
 * Pill: token `--pill` is 999px; CSS `border-radius: 50%` / Tailwind `rounded-full` is 9999px.
 * Both count as pill.
 */
export const PILL_RADIUS_PX = [999, 9999] as const;
export const PILL_RADIUS_PERCENT = 50;

export const FONT_SIZE_CLASS: Record<string, (typeof ALLOWED_FONT_SIZES_PX)[number]> = {
  'text-xs': 12,
  'text-sm': 14,
  'text-base': 16,
  'text-title': 28,
};

export const RADIUS_CLASS: Record<string, 16 | 0 | 'pill'> = {
  rounded: 16,
  'rounded-card': 16,
  'rounded-none': 0,
  'rounded-pill': 'pill',
  'rounded-full': 'pill',
};

/** Exact HEX from `web/src/app/globals.css` `:root` (design-v7 / check-tokens). */
export const TOKEN_COLORS = {
  bg: '#ede6fa',
  card: '#ffffff',
  muted: '#f6f2fd',
  border: '#e6def6',
  ink: '#2a1b4d',
  'fg-2': '#5e537a',
  'fg-3': '#6e6488',
  primary: '#5b2ec8',
  'primary-deep': '#3f1e96',
  'primary-soft': '#efe8fc',
  'primary-fg': '#ffffff',
  blue: '#4da3ff',
  'blue-deep': '#1a5bc0',
  'blue-soft': '#ddeeff',
  green: '#3fcf86',
  'green-deep': '#12804d',
  'green-soft': '#d9f5e6',
  orange: '#ff9a3c',
  'orange-deep': '#b0520c',
  'orange-soft': '#ffebd6',
  pink: '#ff6fae',
  'pink-deep': '#b8215f',
  'pink-soft': '#ffe1ef',
} as const;

export const TOKEN_COLOR_NAMES = Object.keys(TOKEN_COLORS) as (keyof typeof TOKEN_COLORS)[];

export const BANNED_FONT_CLASS = /\btext-(lg|xl|[2-9]xl)\b|\btext-\[\d/;
export const BANNED_RADIUS_CLASS = /\brounded-(sm|md|lg|xl|2xl|3xl)\b|\brounded-\[[^\]]+\]/;
export const BANNED_ARBITRARY_COLOR =
  /\b(bg|text|border|ring|fill|stroke|from|to|via|shadow|outline|decoration)-\[(#|rgb|hsl)/;
export const BANNED_PALETTE_COLOR =
  /\b(bg|text|border|ring|fill|stroke|from|to|via)-(slate|gray|zinc|neutral|stone|red|amber|yellow|lime|emerald|teal|cyan|sky|indigo|violet|purple|fuchsia|rose)-\d{2,3}\b/;
