import type { MetadataRoute } from 'next';
import { PWA_BACKGROUND_COLOR, PWA_THEME_COLOR, pwaManifestIcons } from '@/lib/pwa';

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: '老己',
    short_name: '老己',
    start_url: '/',
    scope: '/',
    id: '/',
    display: 'standalone',
    lang: 'zh-CN',
    theme_color: PWA_THEME_COLOR,
    background_color: PWA_BACKGROUND_COLOR,
    icons: pwaManifestIcons(),
  };
}
