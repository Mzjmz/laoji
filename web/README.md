# laoji-web（FE-1 脚手架）

Next.js 15（App Router）+ React 19 + TypeScript strict + Tailwind 3 + shadcn/ui + TanStack Query + MSW。包管理 pnpm（见 `packageManager`）。
契约：仓库 `api/openapi.yaml`（2.3.0）。`pnpm gen:api` 读 `../api/openapi.yaml`。错误码与文案的唯一来源是仓库 `docs/spec/error-codes.json`（`pnpm gen:errors` 生成映射和 `docs/spec/error-codes.md`）。

## 运行

```bash
pnpm install
pnpm dev                                  # 连真实 /api/v1
NEXT_PUBLIC_API_MOCKING=enabled pnpm dev  # 浏览器走 MSW mock（不调任何外部服务 / LLM）
pnpm lint        # eslint . --max-warnings 0 + check-tokens + prettier --check + 错误映射一致性检查
pnpm typecheck   # tsc --noEmit
pnpm test --run  # vitest（node；组件测试文件头 // @vitest-environment jsdom）
pnpm build       # CI 中 TEST_HOOKS_ENABLED 置空后构建
pnpm format      # prettier --write（只对自己改的文件用，别全仓库刷）
pnpm gen         # openapi 变更后：gen:api（类型）+ gen:errors（错误映射/文案）+ gen:mocks（MSW 路由）
```

`TEST_HOOKS_ENABLED=true` 只允许 staging / 本地；`VERCEL_ENV=production` 时 next.config 直接报错。前端通过 `src/lib/env.ts` 的 `TEST_HOOKS_ENABLED` 读取。

## 目录

```
src/app/                 页面（路由目录 kebab-case）
src/app/api/             route handlers：v1/**（公开，对应 openapi）、internal/**（cron/test，须鉴权）
src/server/              服务端专用（import 'server-only'）；llm/ = LLM 网关（后端维护）
                         ESLint 禁止 src/server、src/app/api 以外的代码 import 它
src/api/generated/       openapi-typescript 生成的类型 schema.d.ts（禁止手改）
src/api/{client,errors,hooks}.ts  旧路径兼容 re-export（@deprecated，新代码用 src/lib）
src/components/ui/       公共组件（PascalCase.tsx），FE-A 维护
src/lib/api/client.ts    fetch 封装：Bearer、错误体 → ApiError（含 Retry-After）
src/lib/api/hooks.ts     TanStack Query：makeQueryClient、useJobCard（phase=running 时轮询）、canRetryJobCard、useJobCardAction 等
src/lib/errors.ts        resolveError(err, ctx) → { key, text, display, cell }；fillCopy(key, vars)
src/lib/generated/error-map.ts  由 scripts/gen-error-map.mjs 从 docs/spec/error-codes.json 生成（禁止手改）
src/lib/track.ts         前端埋点封装（白名单 props、批量 ≤50、≤4KB、ctx、429 按 Retry-After 退避）
src/mocks/               MSW：handlers.ts（场景）、fixtures.ts、generated/routes.ts（openapi 全部 58 个一期接口）
scripts/                 gen-error-map / gen-mock-routes / check-tokens
tests/                   vitest；tests/stubs/server-only.ts 在测试里替代 server-only
```

## 给前端开发2：公共部分怎么用

**设计 token**：只用 Tailwind 里锁定的类。字号 `text-xs`(12) `text-sm`(14) `text-base`(16) `text-title`(28)；圆角 `rounded`/`rounded-card`(16) 或 `rounded-pill`；颜色 `bg-primary` `text-ink` `text-fg-2` `bg-muted` `border-border` 等 token 名；阴影 `shadow-emboss-*`。`text-lg/xl`、`rounded-md/lg`、任意值 `text-[13px]`/`bg-[#..]`、默认色板 `bg-gray-100` 都会被 `check-tokens` 拦下。缺 token 找我加，不要自己写 HEX。

**组件**：`import { Button } from '@/components/ui/Button'`（variant primary/secondary/ghost，size sm/md/lg）；`ErrorText` 行内红字，`variant="body"` 为正文。新增 shadcn 组件由我改成 token 版后放进 `components/ui`。

**接口**：
```ts
import { request } from '@/lib/api/client';
import { useJobCard, useJobCardAction } from '@/lib/api/hooks';
const card = useJobCard(id);              // phase=running 时每 2s 轮询，刷新页面后重新挂载即继续
const regen = useJobCardAction(id, 'breakdown');
const retry = useJobCardAction(id, 'retry'); // 仅 canRetryJobCard(card)（phase=awaiting_retry）才会发请求
```

**错误码 → 文案**：只按 `code` 分支，不解析 message。
```ts
import { resolveError, ApiError } from '@/lib/errors';
const r = resolveError(e as ApiError, 'prep', { 功能: '岗位解析' });  // r.key / r.text / r.display / r.cell
```
ctx 取 `default|prep|resume|qa|ppt|organize|export|space|job_cards`，用来在对照表同一行的多个 key 里选（如 RATE_LIMITED 在 prep 下 → `prep.too_fast`）。文案改动只改 `docs/spec/error-codes.json` 后 `pnpm gen:errors`，不要在代码里写第二份。

**mock 场景**：URL 加 `?mock=step2_fail`、请求头 `x-mock-scenario`，或 `setMockScenario()`。场景：ok、step1/2/3_fail、quota_exhausted、task_in_progress、retry_expired、retry_limit_card/user、circuit_open、too_fast、redact_failed、resume_upload_disabled、ppt_file_deleted、ppt_entry_closed、ppt_link_limit、unauthorized、account_disabled、not_invited、otp_invalid、name_exists。岗位卡轮询会推进 `phase`（running → awaiting_retry / done / failed）。`injectEvents429(times, retryAfterSeconds)` 让接下来若干次 `POST /events` 返回 429，并带 `Retry-After`。

**埋点**：`import { track } from '@/lib/track'; track('question_expand', { category, status })`。只能报 `FRONTEND_EVENTS` 里的事件，props 不在白名单的键会丢掉；正文、JD、简历、检索词、题干不要传。`question_expand` 与 `question_mark` 可同时带 `category` 和 `status`，缺的一侧省略。批量上报的请求体按 openapi `trackEvents.ctx` 自动带 `ctx: { page, app_version, session_id }`（page 为当前路径，最长 100；session_id 存在 sessionStorage）。`POST /events` 收到 429 时按 `Retry-After` 的秒数退避后重发同一批，退避期间不重复发，新事件留在队列里。

## FE-1 追加（17:30 之后）
- 会话：`src/lib/api/session.ts` 只在内存存 access token；`client.ts` 遇到 401 自动 POST /auth/refresh 一次并重放，仍失败则 `notifySessionExpired()`（Providers 里接成 toast `common.session_expired` 并跳转 /login）。
- `t(key, vars)`：`src/lib/i18n.ts`；`handleApiError(e, ctx, vars)`：`src/lib/errors.ts`（toast 类直接弹，红字类返回给页面渲染）。
- SSE：`streamMessage(convId, body, { onDelta, onCitations, onCard, onDone, onError, signal })`，在 `src/lib/api/stream.ts`；没收到 done 就断开时回调 `INTERRUPTED`。
- Hooks：`usePublicConfig()`、`useQuota()`（`item(key)`；`applyRemaining(key, n, warn80)` 返回 true 时提示一次 quota.warn80）、`QUOTA_LABEL`。
- 组件：Button、Input/Textarea(maxCount)、Dialog/Drawer（focus trap、Esc 关闭、initialFocusRef）、Toast(useToast)、Checkbox、ErrorText(error | copyKey+vars，variant="body" 正文)、Markdown（不渲染原始 HTML，链接仅 http/https/mailto）、XiaojiPose/XiaojiMini/XiaojiFamily/RoleArt、EmptyState、Skeleton、Countdown、UploadZone(precheckFile)、QuotaBadge；shell：AppShell（secondary/aside/topRight 插槽）、RouteGuard(decide)。动画类：`animate-shake`。
- MSW：`src/mocks/index.ts` 是总入口（前置合并 `@/mocks/fe-b-auth`，并注册 `mockAuth.reset`）。通用注入：`?mock_error=CODE[&mock_status=&mock_details=JSON]`、`?mock_delay=ms`，也可以用请求头 `x-mock-error` / `x-mock-delay`；场景另有 sse_interrupt、sse_error、sse_no_kb、search_degraded。

## 环境变量 APP_ENV

不设 `APP_ENV` 一律按生产处理（白名单 `isNonProdAppEnv`：只有 `staging`、`dev` 且 `VERCEL_ENV` 不是 `production` 才算非生产）。本地开发请在 `.env.local` 里设 `APP_ENV=dev`，参照 `web/.env.example`。生产必须设置 `XAI_API_KEY`，否则网关加载时失败；dev/test 不设密钥仍走 MockProvider。
