# C17b staging 导出复测（T77-03）

测量日：2026-11-09（北京时间）。只复测导出 1,000 条。检索、列表、首屏、整理和问答不在本项。

Free 档 + 本机 Next.js + 家用网络，结果不代表生产。测点只有上海这一台电脑（老板电脑）。AC-G-4 不因本项关闭。

## 环境

- 本机 Next.js：已在跑的 `next start`，`http://127.0.0.1:3100`，监听 PID 38396，启动器 PID 29348。进程 `APP_ENV=staging`，`PPT_REPO=supabase`。代码树是 `0ceca691`（T72-01 工作区 detached HEAD，与本分支相同）。本轮没有启动、停止或再起一个实例。
- 托管库：Supabase。HTTP API 主机是 `*.supabase.co`。本轮的环境文件没有数据库 URL，没有打开 Postgres，没有读 `pg_database_size`。`system_config.app_env` 只读结果在种子前、测量后和清理后都是 `staging`。没有改 `system_config`，没有写迁移。
- 会话：0 封 OTP。导出沿用 `scripts/perf/perf.mjs` 的固定测试用户，用 service role 管理接口设密码，再走口令换票。D1 的两个用户同样是 `admin.createUser`（`email_confirm: true`）加口令换票，没有调用发信，也没有 `generateLink`。`otp_send_log` 按这两个邮箱计数，接口 200，前后差是 0。
- 更早一次中断的运行留下的 `t7703-*@example.test` 用户：清理前是 0。

## 数据量

种子已经清掉。`scripts/perf/seed.mjs --target staging --count 1000` 退出码 0，只补了 `t72-exp` 空间 1,000 条。条目标签仍是脚本里的 `t72-perf`。`t72-perf` 空间被建出来，条目数是 0。没有重灌 1 万条。

| 时刻（北京） | 未删除条目 | 带 `t72-perf` 标签 | 其中 `t72-exp` | 无此标签 | 该用户 `export_job` | `exports` 列表里该用户对象 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 10:12:02 种子前 | 0 | 0 | 0 | 0 | 0 | 0 |
| 10:12:50 种子后 | 1,000 | 1,000 | 1,000 | 0 | 0 | 0 |
| 10:17:43 导出后、清理前 | 1,000 | 1,000 | 1,000 | 0 | 10 | 10 |
| 10:19:35 清理后 | 0 | 0 | 0 | 0 | 0 | 0 |

`storage.objects` 经 PostgREST 返回 406，本轮用 Storage 列表接口计数。这和 `cleanup.mjs` 用的是同一个列表。

## 网络路径

家用代理是 `http://127.0.0.1:7897`，进程在听。`NO_PROXY` 含 `localhost`、`127.0.0.1`、`::1`。`NODE_USE_ENV_PROXY` 未设置。

`GET /auth/v1/health`，只带 `apikey`，值留在进程里。各 20 次，窗口在 10:12:02 之后，10:12:13 结束。

| 腿 | 样本 | 成功 | p50 | max |
| --- | ---: | ---: | ---: | ---: |
| 直连 | 20 | 20 | 153 ms | 172 ms |
| 代理 `http://127.0.0.1:7897` | 20 | 20 | 406 ms | 555 ms |

导出客户端打 `127.0.0.1:3100`，走直连。种子、换票和清理的 Node `fetch` 没有设置 `NODE_USE_ENV_PROXY`，与上面的直连健康检查同一条腿。10:16 到 10:18 直连出现过 `ECONNRESET`，计数没有变化。随后直连恢复，清理走的仍是直连。没有改代理，也没有改全局配置。

## 导出 1,000 条

条件与 T72-05 的导出腿相同：`APP_ENV=staging`，`--target staging`，空间 `t72-exp`，`POST /api/v1/exports` 后每 2 秒轮询，直到成功、失败或 180 秒。分位数用 `scripts/perf/perf.mjs` 的 `summarize`（最近秩 `ceil(p/100*n)-1`，只统计成功样本）。`--export-samples 10`。

`bench-api.mjs` 的 `runBench` 在导出之前还会各跑至少 100 次检索和列表。本项只复测导出，所以没有跑这两段，也没有跑首屏。导出请求、轮询和分位数与脚本里的导出腿相同。

窗口 10:13:14–10:15:24。监听 PID 在开测时仍是 38396。

| 样本 | 毫秒 | 结果 | POST | 终态 |
| ---: | ---: | --- | ---: | --- |
| 1 | 11,245 | 成功 | 202 | succeeded |
| 2 | 10,401 | 成功 | 202 | succeeded |
| 3 | 13,824 | 成功 | 202 | succeeded |
| 4 | 10,695 | 成功 | 202 | succeeded |
| 5 | 10,386 | 成功 | 202 | succeeded |
| 6 | 18,318 | 成功 | 202 | succeeded |
| 7 | 12,057 | 成功 | 202 | succeeded |
| 8 | 10,740 | 成功 | 202 | succeeded |
| 9 | 10,568 | 成功 | 202 | succeeded |
| 10 | 20,951 | 成功 | 202 | succeeded |

| 样本 | 错误 | 错误率 | p50 | p75 | p95 | 最大 | AC-G-4 导出 ≤60s |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 10 | 0 | 0 | 10.740 s | 13.824 s | 20.951 s | 20.951 s | 未超出 |

10 个样本都在 60 秒以内。本项不改阈值，不改导出代码。

2026-11-08 的预测量（`docs/perf/staging-c17b-20261107.md`）在当时的代码上是 p50 118.7 s、p95 173.5 s。本轮服务端已含 T77-01 的按批读取。

## D1 跨用户 download-link

运行中的 Next 是 `PPT_REPO=supabase`。`POST /api/v1/ppt/projects/{id}/download-link` 按当前用户读 `ppt_project`，先判断属主，再签 Storage。没有调用模型，没有生成 PPT 文件。

用户 A、用户 B 都是 `t7703-<random>@example.test`。先给 B 写一条读书会话和一条 `ppt_project`：`status=succeeded`，`file_key` 为空。然后用 A 的口令会话调用下载链接。

| 调用 | HTTP | `code` | 体里的键 | 有 `url` |
| --- | ---: | --- | --- | --- |
| A 请求随机 uuid | 404 | `NOT_FOUND` | `code`、`message`、`request_id` | 无 |
| A 请求 B 的空 `file_key` 项目 | 404 | `NOT_FOUND` | `code`、`message`、`request_id` | 无 |

两条都是文档里的 404，`message` 为「内容不存在或已删除」。没有 500，响应里没有签名 Storage URL。A 的 `GET /api/v1/entries?limit=1` 是 200，会话有效。

删除两个用户的管理接口都返回 200。删除后该项目行和会话行都是 0，`t7703-*@example.test` 列表是 0。窗口在 10:12:13 之后，10:12:32 结束。

## 清理

`scripts/perf/cleanup.mjs --target staging`：

1. 10:18:55 那一次退出码 1，stderr 只有 `perf: fail`。随后计数仍是带标签 1,000、导出任务 10、对象 10，没有删掉行。
2. 10:19:28–10:19:35 再跑一次退出码 0。stdout：`deleted_tagged=1000`，`tagged_after=0`，`untagged_before=0`，`untagged_after=0`，`total_before=1000`，`total_after=0`。stderr 没有 `storage: fail`。

清理后带标签条目、该用户 `export_job`、`exports` 列表里该用户对象、测试用户、两块空间、profile、`quota_config` 都是 0。无标签条目前后都是 0。`t7703-*` 用户仍是 0。`system_config.app_env` 仍是 `staging`。

## 对照

| 项 | 阈值 | 本次 | 结论 |
| --- | --- | --- | --- |
| 导出 1,000 条 | ≤60s | p50 10.740 s，p75 13.824 s，p95 20.951 s，最大 20.951 s | 未超出 |
| D1 随机 uuid | 404 或 403，无签名 URL | 404 `NOT_FOUND`，无 `url` | 符合 |
| D1 他人空 `file_key` | 404 或 403，无签名 URL | 404 `NOT_FOUND`，无 `url` | 符合 |

Free 档 + 本机 Next.js + 家用网络，结果不代表生产。只有上海一个测点。AC-G-4 不因本项关闭。
