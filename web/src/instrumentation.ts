/**
 * Next.js 启动钩子。生产（!isNonProdAppEnv）缺必填环境变量时在这里失败。
 * NEXT_RUNTIME 按 bundle 内联，edge 包不会打进 Node 侧的检查。
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { assertRequiredEnv } = await import('@/server/config/required-env');
    assertRequiredEnv();
  }
}
