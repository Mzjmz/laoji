// 测试钩子 12：PUT/DELETE /api/internal/test/config（技术方案 v2.2.2 §3 钩子 12、§6.1）。
// 仅 TEST_HOOKS_ENABLED=true 且非 prod 可用；prod/关闭直接 404。
import { getTestConfigStore, handleDelete, handlePut } from '@/server/testConfig';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function PUT(req: Request) {
  return handlePut(req, { store: getTestConfigStore() });
}
export function DELETE(req: Request) {
  return handleDelete(req, { store: getTestConfigStore() });
}
