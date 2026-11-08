# QA-4b staging Playwright 回归（T72-03）

日期：2026-11-08。上一轮（11-07 23:42）在写出结果前被重启打断。本轮接上已有的 `web/playwright.config.ts` 切换，没有改用例断言，没有改基线 PNG，没有发 OTP 邮件，没有改业务代码。

目标实例：已在跑的 `http://127.0.0.1:3100`（`next start`，`APP_ENV=staging`，监听 PID 12420）。本项没有另起、没有停。`GET /api/health` 200，`GET /api/health?deep=1` 200（1.85s），`GET /login` 200。

## 怎么跑

`PLAYWRIGHT_BASE_URL=http://127.0.0.1:3100` 时，配置把 `baseURL` 指到该地址，不启动 `webServer`，项目只留 chromium。其它值直接抛错。未设置时仍是原来的本地 mock：`127.0.0.1:3324`，`APP_ENV=dev`，`NEXT_PUBLIC_API_MOCKING=enabled`，chromium 加 webkit-iphone。

浏览器目录 `PLAYWRIGHT_BROWSERS_PATH=D:\codeSpace\BigModel\laoji\.pw-browsers`。`rtk playwright` 因本机没有 `pnpm` 失败（原文见结果文件），随后用 `node node_modules/@playwright/test/cli.js test` 重跑。继承的 `CI=true` 使 staging 这一轮是 2 workers、失败重试 1 次。

会话不走发码。`admin.createUser` + `generateLink` + `verifyOtp`，`otp-email-sent=0`。跑完按 id 删掉这个用户。

## 网络与可达

Auth 健康：`GET <SUPABASE_URL>/auth/v1/health`，只带头 `apikey`（头文件放在 `wt/tmp-T72-01`，`finally` 删除，`Test-Path` 为 false）。窗口 2026-11-08T19:08:17+08:00 至 19:08:30+08:00。

| 路径 | 次数 | 成功 | p50 | max | 字节 |
| --- | --- | --- | --- | --- | --- |
| 代理 `http://127.0.0.1:7897` | 20 | 20/20 | 0.286s | 0.349s | 2140 |
| 直连 `--noproxy *` | 20 | 20/20 | 0.296s | 0.546s | 2140 |

Playwright 到 Next 是本机回环 `127.0.0.1:3100`，不经代理。窗口 2026-11-08T19:16:17+08:00 至 19:26:17+08:00。34 条都失败，墙钟约 10 分钟。没有下载业务文件。

## 每个 spec

staging，chromium，34 失败 / 0 通过。耗时是 Playwright 打印的单次秒数之和。重试列含 `retry #1`。

| spec | 流程 | 结果 | 条数 | 首次合计 | 含重试 |
| --- | --- | --- | --- | --- | --- |
| `e2e/auth-session.spec.ts` | 登录会话 | 失败 | 4 | 65.2s | 132.6s |
| `e2e/kb-crud.spec.ts` | 条目所在空间与分类 | 失败 | 4 | 64.3s | 132.6s |
| `e2e/kb-entry.spec.ts` | 条目增删改 | 失败 | 3 | 48.6s | 99.1s |
| `e2e/ask-panel.spec.ts` | 问答（本机实例无 `XAI_API_KEY`，模型走 mock） | 失败 | 4 | 66.4s | 134.1s |
| `e2e/prep-flow.spec.ts` | 岗位卡建卡主路径 | 失败 | 2 | 32.7s | 65.5s |
| `e2e/prep-delete-retain.spec.ts` | 岗位卡删卡 | 失败 | 2 | 32.8s | 66.0s |
| `e2e/ppt-download-quota.spec.ts` | PPT 下载链接与额度 | 失败 | 6 | 97.3s | 197.0s |
| `e2e/ppt-done.spec.ts` | PPT 完成后的下载链接 | 失败 | 3 | 48.9s | 99.4s |
| `e2e/export.spec.ts` | 导出 | 失败 | 3 | 49.6s | 99.1s |
| `e2e/export-zip-reset.spec.ts` | 导出 zip | 失败 | 3 | 49.1s | 100.0s |

共同失败点在登录，后面的增删改查、问答、建卡删卡、PPT、导出都没有走到。见缺陷 D-T72-03-1。

## 默认本地 mock

同一批 spec，不设 `PLAYWRIGHT_BASE_URL`，本进程去掉 `CI`，只跑 chromium。`webServer` 在 `127.0.0.1:3324` 打开，`NEXT_PUBLIC_API_MOCKING=enabled`。窗口 2026-11-08T19:29:42+08:00 至 19:32:37+08:00。34 passed（2.9m），退出码 0。未改断言。webkit 项目仍留在未设置 staging 时的配置里，本项按任务只跑 chromium。

| spec | 结果 | 条数 | 合计 |
| --- | --- | --- | --- |
| `e2e/ask-panel.spec.ts` | 通过 | 4 | 8.7s |
| `e2e/auth-session.spec.ts` | 通过 | 4 | 12.9s |
| `e2e/export-zip-reset.spec.ts` | 通过 | 3 | 7.7s |
| `e2e/export.spec.ts` | 通过 | 3 | 7.3s |
| `e2e/kb-crud.spec.ts` | 通过 | 4 | 7.8s |
| `e2e/kb-entry.spec.ts` | 通过 | 3 | 7.0s |
| `e2e/ppt-done.spec.ts` | 通过 | 3 | 9.9s |
| `e2e/ppt-download-quota.spec.ts` | 通过 | 6 | 46.5s |
| `e2e/prep-delete-retain.spec.ts` | 通过 | 2 | 29.4s |
| `e2e/prep-flow.spec.ts` | 通过 | 2 | 27.5s |

## 缺陷

### D-T72-03-1 现有 e2e 登录依赖浏览器 MSW，staging 实例进不了已引导页

复现：对 `http://127.0.0.1:3100` 跑上表十个 spec（chromium）。`e2e/helpers/login.ts` 使用 `old@example.com` 和验证码 `123456`。staging 的 `next start` 在构建时没有 `NEXT_PUBLIC_API_MOCKING=enabled`，页面不挂 MSW。`invite_whitelist` 里这两个邮箱的行数是 0。`AUTH_USE_SUPABASE_OTP` 未设置，发码走 mock mailer，不发 SMTP。界面上「获取验证码」保持原文，或提交后等不到 `[data-page="P04"]`。期望超时 15s。

影响：登录会话、条目增删改查、问答、岗位卡建卡到删卡、PPT 下载链接、导出都停在登录。本项不改断言，也不改业务代码。

无邮件。失败请求写入的 `otp_send_log` 与登录相关 `event` 已按本轮创建的行删掉，计数见下。

## 写入与清理

计数走 service role，只打印数字。跑前：`users=1`，`profile=1`，`space=2`，`entry=10000`，`conversation=0`，`message=0`，`job_card=0`，`ppt_project=0`，`otp_send_log=0`，`event=0`，`system_config.app_env=staging`。`entry=10000` 与 `export_md` 不是本项写的，没有改、没有删。

无邮件会话：用户数 1→2→1，带 `t72-03-` 的用户 0→1→0。`profile` 仍是 1（新用户没有 profile 行）。`GET /api/v1/spaces` 为 401，与 `requireUser` 在没有 profile 时返回未登录一致。`deleteUser` 成功。OTP 邮件 0。

Playwright 登录失败期间写入并已删除：`otp_send_log` 10 行（邮箱仅 `old@example.com` / `new@example.com`，且 id 大于跑前最大值 0），`otp_verify_attempt` 0 行，`login_code_send` 68 行，`login_click` 58 行，`login_fail` 58 行，`page_view` 且 `page=/login` 67 行。

清理后：`users=1`，`profile=1`，`space=2`，`entry=10000`，`otp_send_log=0`，`job_card=0`，`ppt_project=0`。剩下 `event=7`，名称都是 `export_md`。这十个 spec 没有走到导出，这 7 行没有删。

运行中的 Next 进程：`TEST_HOOKS_ENABLED`、`PREP_REPO`、`PPT_REPO`、`LLM_MODE`、`XAI_API_KEY` 都未设置。问答若能进到服务端，会因无密钥走 mock，本轮没有发出模型请求。本项没有改 `system_config`，也没有改这些环境变量。

Docker 桌面引擎的管道不存在。没有启动 Docker。`npx supabase status -o env`（S-CFG）退出码 1，因此 `web/tests/db` 这一路没有跑。
