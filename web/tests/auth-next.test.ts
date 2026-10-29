import { describe, expect, it } from 'vitest';
import { afterLoginPath, loginHref, safeNext } from '@/lib/auth/routes';

const oldUser = { is_new_user: false, onboarded: true };
const newUser = { is_new_user: true, onboarded: false };
const pendingUser = { is_new_user: false, onboarded: false };

/** 合法站内路径：原样返回。 */
const ACCEPT = [
  '/knowledge',
  '/settings',
  '/chat?c=1',
  '/prep/questions',
  '/knowledge/search?q=star',
  '/reading',
  '/help/resume-privacy',
  '/',
  '/settings?tab=account',
  '/knowledge/login',
] as const;

/**
 * 非法：协议相对、反斜杠、外链、javascript、控制字符、/login 前缀，以及解码后才露馅的写法。
 * 不合格一律是 null。
 */
const REJECT = [
  '//x',
  '//evil.com',
  '/\\x',
  '/\\evil.com',
  'https://evil.com',
  'http://evil.com',
  'javascript:alert(1)',
  '/javascript:alert(1)',
  '/https://evil.com',
  '/login',
  '/login/',
  '/login?next=/settings',
  '/login/more',
  '/Login',
  '/LOGIN?x=1',
  '/knowledge\n',
  '/knowledge\r\nSet-Cookie: a',
  '/a\u0000b',
  '/a\tb',
  '/%2f%2fx',
  '/%2F%2Fevil.com',
  '/%5Cx',
  '/%5c%5cevil.com',
  '/%09/settings',
  '/%252f%252fx',
  '/%6cogin',
  '/%6C%6F%67%69%6E',
  '/knowledge%0a',
  'http%3A%2F%2Fevil.com',
  'javascript%3Aalert(1)',
  ' /knowledge',
  '\\evil.com',
  '',
] as const;

const nextOf = (href: string) => new URL(href, 'http://127.0.0.1').searchParams.get('next');

describe('safeNext', () => {
  it.each(ACCEPT)('接受站内路径 %s', (path) => {
    expect(safeNext(path)).toBe(path);
  });

  it.each(REJECT)('拒绝 %j', (path) => {
    expect(safeNext(path)).toBeNull();
  });

  it('null 与 undefined 回默认', () => {
    expect(safeNext(null)).toBeNull();
    expect(safeNext(undefined)).toBeNull();
  });

  it('坏的百分号编码拒绝', () => {
    expect(safeNext('/%E0%A4%A')).toBeNull();
  });
});

describe('loginHref', () => {
  it('/settings 带 next，解码后仍是 /settings', () => {
    const href = loginHref('/settings');
    expect(href).toBe('/login?next=%2Fsettings');
    expect(nextOf(href)).toBe('/settings');
    expect(safeNext(nextOf(href))).toBe('/settings');
  });

  it('查询串一并编码，再读回来还是原路径', () => {
    const href = loginHref('/chat?c=1');
    expect(nextOf(href)).toBe('/chat?c=1');
    expect(safeNext(nextOf(href))).toBe('/chat?c=1');
  });

  it('当前页不合格时裸 /login，不带 next', () => {
    for (const path of [
      '/login',
      '//evil.com',
      'https://evil.com',
      'javascript:alert(1)',
      '/\\x',
    ]) {
      const href = loginHref(path);
      expect(href, path).toBe('/login');
      expect(nextOf(href), path).toBeNull();
    }
  });
});

describe('登录成功去向', () => {
  it('老用户且已引导：合法 next 原路返回', () => {
    expect(afterLoginPath(oldUser, '/settings')).toBe('/settings');
    expect(afterLoginPath(oldUser, '/chat?c=1')).toBe('/chat?c=1');
  });

  it('老用户且已引导：外链、/login 和空 next 回 /knowledge', () => {
    expect(afterLoginPath(oldUser, 'https://evil.com')).toBe('/knowledge');
    expect(afterLoginPath(oldUser, 'http://evil.com')).toBe('/knowledge');
    expect(afterLoginPath(oldUser, '//evil.com')).toBe('/knowledge');
    expect(afterLoginPath(oldUser, '/\\x')).toBe('/knowledge');
    expect(afterLoginPath(oldUser, 'javascript:alert(1)')).toBe('/knowledge');
    expect(afterLoginPath(oldUser, '/login')).toBe('/knowledge');
    expect(afterLoginPath(oldUser, '/login?next=/settings')).toBe('/knowledge');
    expect(afterLoginPath(oldUser, null)).toBe('/knowledge');
    expect(afterLoginPath(oldUser)).toBe('/knowledge');
  });

  it('新用户或未引导仍去 /onboarding，不跟 next（AC-01-7）', () => {
    expect(afterLoginPath(newUser, '/settings')).toBe('/onboarding');
    expect(afterLoginPath(newUser, 'https://evil.com')).toBe('/onboarding');
    expect(afterLoginPath(newUser, null)).toBe('/onboarding');
    expect(afterLoginPath(pendingUser, '/settings')).toBe('/onboarding');
    expect(afterLoginPath(pendingUser, '/knowledge')).toBe('/onboarding');
    expect(afterLoginPath({ is_new_user: true, onboarded: true }, '/settings')).toBe('/onboarding');
  });
});
