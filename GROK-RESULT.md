# GROK-RESULT fix/main-be18-tests

只改了测试与 mock。未改 `src` 业务代码。三次代码提交均远小于 400 行。

## 1. `web/tests/server/export/routes.test.ts`（4 个用例 500）

原因：`POST/GET /exports` 经 `guardExportIp` / `guardExportUser` 调用 `rateLimit` → `getServiceRpcClient`。测试里 `setServiceClient(null)`，且 `APP_ENV` 未设时按生产处理，于是抛 `INTERNAL_ERROR` / `service_rpc_client_missing`，四个用例都得到 500。

修复：按 `tests/server/http/rate-limit.test.ts` 的做法，用 `setServiceClient` 注入假的 service RPC 客户端。`rate_limit_hit` 按 `p_key` 计数，未超限 `ok: true`，超限 `retry_after: 1`。原断言不变，包括同一用户第 11 次 POST 返回 429 且 `Retry-After > 0`。每个用例前清空计数，结束后 `setServiceClient(null)`。

提交：`bbf1b0f35a5b918a86fdb897a5c9384db02b7fca`

## 2. `web/tests/quota.test.ts`（2 个用例）

原因：`fixtures.ts` 里 `STUB.getQuota` 已包含 schema 字段，且 `remaining = limit − (used + reserved)`：

- `organize_daily`：used 4、reserved 0、limit 30、remaining 26、warn80 false
- `ppt_daily`：used 1、reserved 0、limit 3、remaining 2、warn80 false
- `export_daily`：used 1、reserved 0、limit 5、remaining 4、warn80 false

上限与 `MemoryRepo.quotaDefaults` / `testConfig` 一致（30 / 3 / 5）。`remaining` 与 `getQuota` 的口径一致。MSW 里 `prepHandlers` 排在通用桩之前，`GET /quota` 实际返回的是 prep mock，这三项写成 used 0、remaining 等于 limit，所以响应和 fixture 对不上。

修复：未改 fixture 数值（已与 schema 和用例断言一致）。prep mock 改为读取同一份 `STUB.getQuota` 记录，`remaining` 用 `max(0, limit − (used + reserved))` 重算，并保留 schema 上的 `warn80`。`jobprep_daily` 仍跟 prep 内存状态走，避免影响岗位卡配额场景。

提交：`9614f511762d16c0a4ccec951b6f3115eb651473`

## 3. `web/tests/server/export/zip.test.ts`（Linux 上 2 个用例）

原因：空归档与中文文件名两个用例执行 `tar -xf a.zip`。Windows 的 bsdtar 能解 zip，本机因此通过；Linux 的 GNU tar 不能读 zip，非 ENOENT 的失败会被抛出。

修复：去掉对系统 `tar` 的依赖。测试在 Node 里从 EOCD 走到 central directory，核对条目数、UTF-8 标志位和 CRC，再用现有 `unzip`（同样读 central directory，并用 inflateRaw 核对正文）检查中文文件名与内容。Windows 与 Linux 走同一条路径。

提交：`fa09c5c7fdfad4179079db7c0475e24d8442a7b7`

## 命令

工作树 `web` 下没有 `node_modules`，调用的是接到 `main-check` 工作树同一套依赖上的 `web\node_modules\.bin`（锁文件一致）。未执行 pnpm install。

- `tsc --noEmit`：退出码 0，无诊断。
- `eslint --max-warnings 0 tests/server/export/routes.test.ts tests/server/export/zip.test.ts src/mocks/prep/handlers.ts`：退出码 0。
- `vitest run --maxWorkers=4`：56 个文件，540 个测试通过，0 失败（约 9.16s）。

## 提交

- `bbf1b0f35a5b918a86fdb897a5c9384db02b7fca` test(export): inject service RPC client in export route tests
- `9614f511762d16c0a4ccec951b6f3115eb651473` test(quota): align organize/ppt/export mock with fixtures
- `fa09c5c7fdfad4179079db7c0475e24d8442a7b7` test(export): verify zip via central directory instead of tar
- `cd88e8194d0c1a64606ec0e7cc1707bb3fe6e7e9` docs: record be18 test-fix causes and commit hashes
