import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PNG } from 'pngjs';
import manifest from '@/app/manifest';
import { metadata, viewport } from '@/app/layout';
import { GET } from '@/app/pwa-icon/[size]/[purpose]/route';
import {
  PWA_BACKGROUND_COLOR,
  PWA_ICON_PURPOSES,
  PWA_ICON_SIZES,
  PWA_THEME_COLOR,
} from '@/lib/pwa';

const WEB = path.resolve(__dirname, '../..');
const REPO = path.resolve(WEB, '..');
const BG = [0xed, 0xe6, 0xfa] as const;

function pixel(png: PNG, x: number, y: number): [number, number, number, number] {
  const i = (png.width * y + x) * 4;
  return [png.data[i]!, png.data[i + 1]!, png.data[i + 2]!, png.data[i + 3]!];
}

function nearBg(sample: [number, number, number, number]): boolean {
  return (
    sample[3] > 240 &&
    Math.abs(sample[0] - BG[0]) <= 8 &&
    Math.abs(sample[1] - BG[1]) <= 8 &&
    Math.abs(sample[2] - BG[2]) <= 8
  );
}

function contentBounds(png: PNG): { h: number; w: number; cx: number; top: number } {
  let minX = png.width;
  let minY = png.height;
  let maxX = 0;
  let maxY = 0;
  for (let y = 0; y < png.height; y++) {
    for (let x = 0; x < png.width; x++) {
      if (nearBg(pixel(png, x, y))) continue;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  return { w: maxX - minX + 1, h: maxY - minY + 1, cx: (minX + maxX) / 2, top: minY };
}

async function iconPng(size: number, purpose: string): Promise<PNG> {
  const res = await GET(new Request('http://127.0.0.1/pwa-icon'), {
    params: Promise.resolve({ size: String(size), purpose }),
  });
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toContain('image/png');
  const bytes = Buffer.from(await res.arrayBuffer());
  expect(bytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  return PNG.sync.read(bytes);
}

describe('PWA manifest', () => {
  it('manifest 字段、四张图标和页面 link[rel=manifest]', () => {
    const body = manifest();
    expect(body).toMatchObject({
      name: '老己',
      short_name: '老己',
      start_url: '/',
      scope: '/',
      id: '/',
      display: 'standalone',
      lang: 'zh-CN',
      theme_color: '#5b2ec8',
      background_color: '#ede6fa',
    });
    expect(body.theme_color).toBe(PWA_THEME_COLOR);
    expect(body.background_color).toBe(PWA_BACKGROUND_COLOR);
    expect(body.prefer_related_applications).toBeUndefined();
    expect(body.icons).toHaveLength(4);
    const icons = body.icons ?? [];
    for (const size of PWA_ICON_SIZES) {
      for (const purpose of PWA_ICON_PURPOSES) {
        expect(icons).toContainEqual({
          src: `/pwa-icon/${size}/${purpose}`,
          sizes: `${size}x${size}`,
          type: 'image/png',
          purpose,
        });
      }
    }
    expect(metadata.applicationName).toBe('老己');
    expect(metadata.title).toBe('老己');
    expect(metadata.manifest).toBe('/manifest.webmanifest');
    expect(viewport.themeColor).toBe('#5b2ec8');
    const layout = fs.readFileSync(path.join(WEB, 'src/app/layout.tsx'), 'utf8');
    expect(layout).toContain('isTrialBridge(process.env)');
    expect(layout).toContain('trialBridge={trialBridge}');
    expect(layout).toContain("manifest: '/manifest.webmanifest'");
    // Next 15 用 metadata.manifest 输出 <link rel="manifest" href="/manifest.webmanifest">。
    // app/manifest.ts 再把同一地址写进静态 metadata。
  });

  it('图标是声明的尺寸，maskable 主体在中央约 80%', async () => {
    for (const size of PWA_ICON_SIZES) {
      const any = await iconPng(size, 'any');
      const maskable = await iconPng(size, 'maskable');
      expect(any.width).toBe(size);
      expect(any.height).toBe(size);
      expect(maskable.width).toBe(size);
      expect(maskable.height).toBe(size);
      for (const png of [any, maskable]) {
        expect(nearBg(pixel(png, 0, 0))).toBe(true);
        expect(nearBg(pixel(png, size - 1, size - 1))).toBe(true);
      }
      const anyBox = contentBounds(any);
      const maskBox = contentBounds(maskable);
      expect(anyBox.h / size).toBeGreaterThan(0.9);
      expect(maskBox.h / size).toBeGreaterThan(0.7);
      expect(maskBox.h / size).toBeLessThan(0.85);
      expect(Math.abs(maskBox.cx - (size - 1) / 2)).toBeLessThan(size * 0.05);
      // 触角不在水平正中。用内容顶边区分满幅 any 和中央 80% 的 maskable。
      expect(anyBox.top / size).toBeLessThan(0.05);
      expect(maskBox.top / size).toBeGreaterThan(0.08);
    }
  }, 60_000);

  it('未知尺寸或 purpose 返回 404', async () => {
    const res = await GET(new Request('http://127.0.0.1/pwa-icon'), {
      params: Promise.resolve({ size: '32', purpose: 'any' }),
    });
    expect(res.status).toBe(404);
  });

  it('不加 service worker，基线 PNG 与 xj-mini 未改', () => {
    expect(fs.existsSync(path.join(WEB, 'public/sw.js'))).toBe(false);
    const files = [
      'src/lib/pwa.ts',
      'src/lib/pwa-icon.tsx',
      'src/app/manifest.ts',
      'src/app/layout.tsx',
      'src/app/providers.tsx',
      'src/app/pwa-icon/[size]/[purpose]/route.ts',
    ];
    for (const rel of files) {
      expect(fs.readFileSync(path.join(WEB, rel), 'utf8'), rel).not.toMatch(/caches\./);
    }
    const providers = fs.readFileSync(path.join(WEB, 'src/app/providers.tsx'), 'utf8');
    expect(providers).toContain('if (!API_MOCKING) return;');
    expect(providers).toContain('@/mocks/browser');
    const diff = execFileSync(
      'git',
      [
        'diff',
        '--name-only',
        'origin/main',
        '--',
        'web/public/assets/xj-mini.png',
        'web/tests/visual/baseline/prep-states.png',
      ],
      { cwd: REPO, encoding: 'utf8' },
    );
    expect(diff.trim()).toBe('');
  });
});
