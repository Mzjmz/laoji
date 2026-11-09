import { FlatCompat } from '@eslint/eslintrc';
const compat = new FlatCompat({ baseDirectory: import.meta.dirname });
const config = [
  {
    ignores: [
      '.next/**',
      'node_modules/**',
      'src/api/generated/**',
      'src/mocks/generated/**',
      'public/mockServiceWorker.js',
      'next-env.d.ts',
      'playwright-report/**',
      'test-results/**',
      'blob-report/**',
    ],
  },
  ...compat.extends('next/core-web-vitals', 'next/typescript'),
  {
    // 客户端/共享代码禁止引用服务端目录（开发规范：src/server 仅服务端，配合 server-only）
    files: ['src/**/*.{ts,tsx}'],
    // instrumentation 是服务端启动钩子，要调用 src/server 的生产环境变量检查。
    // 登录页和根布局是服务端组件，只调用 isLocalTrial / isTrialBridge 并把布尔传给客户端。
    ignores: [
      'src/server/**',
      'src/app/api/**',
      'src/instrumentation.ts',
      'src/app/login/page.tsx',
      'src/app/layout.tsx',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@/server', '@/server/*', '**/server/*', '../server/*'],
              message: 'src/server 仅限服务端（src/server、src/app/api）引用',
            },
          ],
        },
      ],
    },
  },
];
export default config;
