// @vitest-environment jsdom
/**
 * Q19-10：附录 F 的五句走 t(key)，可见文字逐字不变，并带 data-copy-key。
 * 分类重名走 category.name_exists（「分类名已存在，换一个吧」）。
 * 源码不写这句，也不使用 entry.limit。entry.limit 定稿是 toast 文案。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PrepStateBoard } from '@/components/prep/StateCells';
import { COPY, type CopyKey } from '@/lib/generated/error-map';
import { renderWithProviders } from './components/render-with-providers';

vi.mock('next/navigation', () => ({
  usePathname: () => '/login',
  useRouter: () => ({ replace: () => {}, push: () => {}, refresh: () => {} }),
  useSearchParams: () => new URLSearchParams(),
}));

import { LoginScreen } from '@/app/login/_components/LoginScreen';

const WEB = path.resolve(__dirname, '..');

/** 附录 F 原句。测试里写死，不从调用点反推。 */
const APPENDIX_F = {
  'prep.card_deleted': '已删除岗位卡',
  'prep.match_no_resume': '未上传简历，仅供参考',
  'prep.upload_resume_cta': '上传简历，匹配更准',
  'prep.match_guide': '还没有可对照的信息。上传简历、写一段自述或记录几条知识，就能计算匹配度',
  'prep.coming_soon': '即将开放',
} as const satisfies Record<string, string>;

/** J26 上传关闭时的 J2 变体：去掉「上传简历、」，不是附录 F 原句。 */
const GUIDE_UPLOAD_OFF = '还没有可对照的信息。写一段自述或记录几条知识，就能计算匹配度';

const UI_FILES = [
  'src/components/prep/StateCells.tsx',
  'src/app/login/_components/LoginScreen.tsx',
];

function read(rel: string) {
  return fs.readFileSync(path.join(WEB, rel), 'utf8');
}

function nodesOf(key: string) {
  return [...document.querySelectorAll(`[data-copy-key="${key}"]`)];
}

function assertKeyed(key: keyof typeof APPENDIX_F) {
  const text = APPENDIX_F[key];
  expect(COPY[key as CopyKey]).toBe(text);
  const nodes = nodesOf(key);
  expect(nodes.length, key).toBeGreaterThan(0);
  for (const node of nodes) expect(node.textContent, key).toBe(text);
}

afterEach(() => cleanup());

describe('Q19-10 附录 F 五句', () => {
  it('appendix F prep.card_deleted：状态板逐字等于附录 F 且带 data-copy-key', () => {
    render(createElement(PrepStateBoard));
    assertKeyed('prep.card_deleted');
  });

  it('appendix F prep.match_no_resume：状态板逐字等于附录 F 且带 data-copy-key', () => {
    render(createElement(PrepStateBoard));
    assertKeyed('prep.match_no_resume');
  });

  it('appendix F prep.upload_resume_cta：状态板逐字等于附录 F 且带 data-copy-key', () => {
    render(createElement(PrepStateBoard));
    assertKeyed('prep.upload_resume_cta');
  });

  it('appendix F prep.match_guide：状态板逐字等于附录 F 且带 data-copy-key', () => {
    render(createElement(PrepStateBoard));
    assertKeyed('prep.match_guide');
    const cell = document.querySelector('[data-cell="J26"]');
    expect(cell?.textContent).toContain(GUIDE_UPLOAD_OFF);
    expect(cell?.textContent).not.toContain('上传简历、');
    const variant = [...(cell?.querySelectorAll('div') ?? [])].find(
      (el) => el.textContent === GUIDE_UPLOAD_OFF,
    );
    expect(variant?.getAttribute('data-copy-key')).toBeNull();
  });

  it('appendix F prep.coming_soon：登录页微信角标逐字等于附录 F 且带 data-copy-key', () => {
    renderWithProviders(createElement(LoginScreen));
    const wechat = screen.getByTestId('wechat-login');
    const badge = wechat.querySelector('[data-copy-key="prep.coming_soon"]');
    expect(badge?.textContent).toBe(APPENDIX_F['prep.coming_soon']);
    expect(COPY['prep.coming_soon']).toBe(APPENDIX_F['prep.coming_soon']);
    expect(wechat.textContent).toContain('微信登录');
    expect(wechat.textContent).toContain(APPENDIX_F['prep.coming_soon']);
  });

  it('StateCells 与 LoginScreen 不再把这五句写成字面量', () => {
    for (const rel of UI_FILES) {
      const src = read(rel);
      for (const text of Object.values(APPENDIX_F)) {
        expect(src, `${rel} ${text}`).not.toContain(text);
      }
    }
  });

  it('CategoryActions 重名使用 category.name_exists，字面量不在', () => {
    expect(COPY['category.name_exists']).toBe('分类名已存在，换一个吧');
    expect(COPY['entry.limit']).toBe('这个空间的条目满了，删掉一些再添加吧');
    const src = read('src/app/knowledge/_components/CategoryActions.tsx');
    expect(src).toContain("key: 'category.name_exists'");
    expect(src).toContain('<ErrorText copyKey={e.key} />');
    expect(src).not.toContain('分类名已存在');
    expect(src).not.toContain('分类名已存在，换一个吧');
    expect(src).not.toContain('const NAME_EXISTS');
    expect(src).not.toContain('TODO(FE-A)');
    expect(src).not.toContain('text: string');
    expect(src).not.toContain('entry.limit');
  });
});
