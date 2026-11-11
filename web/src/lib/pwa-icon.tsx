/* eslint-disable @next/next/no-img-element -- next/og ImageResponse 只绘制 img */
import 'server-only';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { ImageResponse } from 'next/og';
import {
  PWA_BACKGROUND_COLOR,
  PWA_MASKABLE_SCALE,
  type PwaIconPurpose,
  type PwaIconSize,
} from '@/lib/pwa';

function miniPath(): string {
  const candidates = [
    path.join(process.cwd(), 'public', 'assets', 'xj-mini.png'),
    path.join(process.cwd(), 'web', 'public', 'assets', 'xj-mini.png'),
  ];
  const found = candidates.find((item) => existsSync(item));
  if (!found) throw new Error('xj-mini.png not found');
  return found;
}

/** 从 xj-mini.png 生成图标。maskable 把主体留在中央约 80%。 */
export async function pwaIconResponse(
  size: PwaIconSize,
  purpose: PwaIconPurpose,
): Promise<ImageResponse> {
  const bytes = await readFile(miniPath());
  const src = `data:image/png;base64,${bytes.toString('base64')}`;
  const box = purpose === 'maskable' ? Math.round(size * PWA_MASKABLE_SCALE) : size;
  return new ImageResponse(
    <div
      style={{
        width: size,
        height: size,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: PWA_BACKGROUND_COLOR,
      }}
    >
      <img alt="" height={box} src={src} width={box} />
    </div>,
    { width: size, height: size },
  );
}
