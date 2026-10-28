import { configDefaults, defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'node:path';

// 默认 pnpm test 不收集 tests/db。点名 tests/db 时放开，CI 的 pnpm vitest run tests/db 才能跑到。
const dbAsked = process.argv.some((arg) => arg.replaceAll('\\', '/').includes('tests/db'));

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
      'server-only': path.resolve(__dirname, 'tests/stubs/server-only.ts'),
    },
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.{ts,tsx}'],
    exclude: dbAsked ? [...configDefaults.exclude] : [...configDefaults.exclude, 'tests/db/**'],
    setupFiles: ['tests/setup.ts'],
    // 未设 APP_ENV 时按生产处理。岗位解析走 rateLimit → getServiceRpcClient，
    // 缺 service key 会抛 service_rpc_client_missing。只钉测试进程，不改应用运行时。
    env: {
      APP_ENV: 'dev',
    },
  },
});
