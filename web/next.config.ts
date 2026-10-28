import type { NextConfig } from 'next';
import pkg from './package.json';
import { assertApiMockingOffInProduction, headers as securityHeaders } from './security-headers';
/**
 * TEST_HOOKS_ENABLED：仅 staging/本地测试打开（技术方案测试钩子，BE-14）。生产构建必须为空，
 * CI 在 TEST_HOOKS_ENABLED 置空后构建。前端只通过 NEXT_PUBLIC_TEST_HOOKS 读取该布尔值。
 */
const testHooks = process.env.TEST_HOOKS_ENABLED === 'true';
if (testHooks && process.env.VERCEL_ENV === 'production')
  throw new Error('生产环境禁止开启 TEST_HOOKS_ENABLED');
/**
 * NEXT_PUBLIC_API_MOCKING=enabled 只允许非生产。VERCEL_ENV=production 时加载本文件即抛错，
 * 生产构建失败。
 */
assertApiMockingOffInProduction();
const config: NextConfig = {
  reactStrictMode: true,
  // msw/browser 只在浏览器 mock 模式下动态加载；服务端包里置空，避免 webpack 解析 exports 失败
  webpack: (cfg, { isServer }) => {
    if (isServer) cfg.resolve.alias = { ...cfg.resolve.alias, 'msw/browser': false };
    // 源码以 .js/.mjs 后缀引用 .ts；webpack 需把这些后缀映射回 TypeScript
    cfg.resolve.extensionAlias = {
      '.js': ['.ts', '.tsx', '.js'],
      '.mjs': ['.mts', '.mjs'],
    };
    return cfg;
  },
  env: {
    NEXT_PUBLIC_TEST_HOOKS_ENABLED: testHooks ? 'true' : '',
    NEXT_PUBLIC_API_MOCKING: process.env.NEXT_PUBLIC_API_MOCKING ?? '',
    NEXT_PUBLIC_APP_VERSION: pkg.version,
  },
  headers: async () => securityHeaders(),
};
export default config;
