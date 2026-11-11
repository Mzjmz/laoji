/** 与 globals.css 的 --primary / --bg 相同。manifest 与 next/og 不能写 var()。 */
export const PWA_THEME_COLOR = '#5b2ec8'; // check-tokens-ignore
export const PWA_BACKGROUND_COLOR = '#ede6fa'; // check-tokens-ignore

export const PWA_ICON_SIZES = [192, 512] as const;
export type PwaIconSize = (typeof PWA_ICON_SIZES)[number];

export const PWA_ICON_PURPOSES = ['any', 'maskable'] as const;
export type PwaIconPurpose = (typeof PWA_ICON_PURPOSES)[number];

/** maskable 安全区：整张插画放在中央 80%，四周用背景色铺满。 */
export const PWA_MASKABLE_SCALE = 0.8;

export function isPwaIconSize(value: number): value is PwaIconSize {
  return (PWA_ICON_SIZES as readonly number[]).includes(value);
}

export function isPwaIconPurpose(value: string): value is PwaIconPurpose {
  return (PWA_ICON_PURPOSES as readonly string[]).includes(value);
}

export function pwaIconSrc(size: PwaIconSize, purpose: PwaIconPurpose): string {
  return `/pwa-icon/${size}/${purpose}`;
}

export function pwaManifestIcons(): {
  src: string;
  sizes: string;
  type: 'image/png';
  purpose: PwaIconPurpose;
}[] {
  return PWA_ICON_SIZES.flatMap((size) =>
    PWA_ICON_PURPOSES.map((purpose) => ({
      src: pwaIconSrc(size, purpose),
      sizes: `${size}x${size}`,
      type: 'image/png' as const,
      purpose,
    })),
  );
}
