// 测试钩子 12：PUT/DELETE /api/internal/test/config（技术方案 v2.2.2 §3 钩子 12、§6.1）。
// 仅 TEST_HOOKS_ENABLED=true 且非 prod 可用；prod/关闭直接 404。
import {
  handleDelete,
  handlePut,
  InMemoryTestConfigStore,
  type TestConfigStore,
} from '@/server/testConfig';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// TODO(BE-3/BE-14)：接入 Supabase service_role 后换成 PgTestConfigStore（表 test_config_override，迁移 0008）。
let store: TestConfigStore | undefined;
function getStore(): TestConfigStore {
  return (store ??= new InMemoryTestConfigStore());
}

export function PUT(req: Request) {
  return handlePut(req, { store: getStore() });
}
export function DELETE(req: Request) {
  return handleDelete(req, { store: getStore() });
}
