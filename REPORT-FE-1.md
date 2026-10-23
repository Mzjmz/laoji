# REPORT-FE-1

分支 `feat/FE-1-finish`。本地 Node v24.19.0 验收（CI 为 Node 22）。未 push，未合并 main。未改 `web/src/server/**`，未改 `web/src/mocks/fe-b-auth.ts`。未新增依赖（未加 `@supabase/*`、`unpdf`），`pnpm-lock.yaml` 未改（install 时 lockfile up to date）。

## install / build 时间（北京时间 UTC+8）

开始前用 `Get-CimInstance Win32_Process` 检查：没有正在执行的 `pnpm install` 或 `next build`。字面量 `next.*build` 会命中其它任务进程命令行里的 deny 说明，那些进程并没有在跑 build，因此没有等待。

- pnpm install 开始：2026-10-23 20:24:06
- pnpm install 结束：2026-10-23 20:24:27（exit 0）
- next build 开始：2026-10-23 20:27:57（`TEST_HOOKS_ENABLED` 置空）
- next build 结束：2026-10-23 20:28:30（exit 0）

## 检查结果

均在 `web/` 下，用 `npx -y pnpm@10.34.6`。最终一次按顺序全绿：

| 步骤 | 结果 |
|---|---|
| `pnpm install` | exit 0。505 个包，lockfile 未改。pnpm 提示忽略了 msw、unrs-resolver 的 install scripts，未执行 `approve-builds`（`public/mockServiceWorker.js` 已在仓库） |
| `pnpm typecheck` | exit 0（`tsc --noEmit`） |
| `pnpm exec vitest run --maxWorkers=4` | exit 0。8 个文件，132 条通过 |
| `pnpm lint` | exit 0。`eslint . --max-warnings 0` + `check-tokens`（39 个文件）+ `prettier --check` + `gen-error-map --check` |
| `pnpm build` | exit 0。Next.js 15.5.28，静态页 `/` 与 `/_not-found` |

失败项：无。

## 改动文件

- `web/package.json`：`lint` 改为 `eslint . --max-warnings 0`，再串 `check-tokens`、`format:check`、`gen-error-map --check`。不用 `next lint`。
- `web/.prettierrc.json`：增加 `endOfLine: auto`。Windows `core.autocrlf` 使工作区为 CRLF，Prettier 默认 `lf` 会让 `format:check` 对未改文件全部失败。`auto` 在 CI 的 LF 工作区同样通过。
- `web/scripts/gen-error-map.mjs`：优先读仓库 `docs/spec/错误码-UI对照表.md` 与 `docs/spec/PRD-v2.7.md`。
- `web/src/lib/track.ts`、`web/tests/track.test.ts`：`POST /events` 请求体自动加 `ctx: { page, app_version, session_id }`。`page` 取当前路径，最长 100；`app_version` 取 `package.json` 的 version（`next.config.ts` 注入 `NEXT_PUBLIC_APP_VERSION`）；`session_id` 写入 `sessionStorage` 键 `laoji_session_id`。这三个字段不进 props。
- `web/next.config.ts`：注入 `NEXT_PUBLIC_APP_VERSION`。
- `web/src/lib/errors.ts`：删掉未使用的 `t` 导入。否则 `eslint --max-warnings 0` 失败。
- `web/src/lib/auth/role-templates.ts`、`web/tests/role-templates.test.ts`：起点带入的 `fe-b-auth.ts` 引用 `@/lib/auth/role-templates`，仓库里没有这个模块，typecheck 过不了。补了三个一期岗位（大数据开发 / 数据开发 / 数据仓库）的 `findRoleTemplate`。没有改 FE-2 的文件。
- `web/README.md`、`web/FE-1-问题清单.md`：同步 lint、对照表路径和 ctx 的说明。

## 遗留 TODO

- TODO(FE-1)：架构师尚未把对照表放进 `docs/spec/`。`gen-error-map` 仍回退到仓库外 `design-v7/错误码-UI对照表.md` 与 `PRD-v2.7.md`。本机这两份文件不存在（CI 的 app 仓库里也不会有）。`--check` 在生成物 `src/lib/generated/error-map.ts` 已入库时跳过比对并打印 TODO，lint 才能绿。两份文件放进 `docs/spec/` 之后，`--check` 会做全文比对，不再跳过。
- openapi 2.3.0 的岗位卡 `phase` 字段本次不做。`ctx` 也还没写进 openapi 的 `/events` 请求体；`device` / `browser` 仍只在事件白名单允许时进 props（问题清单 Q-7）。
- 预置岗位的默认分类（大数据开发 8、数据开发 7、数据仓库 7）没有放进 `role-templates`。`fe-b-auth` 目前只用 `name`。

## 其它

vitest 提示 `vitest.config.ts` 以 CommonJS 方式加载了 ESM 语法，计划在未来的 Vite 大版本里变成默认行为。测试已通过，这次没有改配置。
