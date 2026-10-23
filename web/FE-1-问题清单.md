# FE-1 问题清单（文档冲突 / 待裁定，前端未自行拍板）

记录：opcs-前端开发（FE-A），2026-10-23（北京时间）

| # | 涉及 | 问题 | 前端当前处理 |
|---|---|---|---|
| Q-1 | CI | `ops/.github/workflows/ci.yml` 初稿迁移目录是 `db/migrations`，`app/.github/workflows/ci.yml` 和开发规范 §6 是 `supabase/migrations`；架构师群消息曾说 `/workspace/laoji/db/migrations` | 不涉及前端，按 app 内 CI 为准 |
| Q-2 | 开发规范 §3 | `lint` 写的是 `next lint --max-warnings 0 && check-tokens`；`next lint` 在 Next 15.5 已弃用（Next 16 移除） | 收尾改为 `eslint . --max-warnings 0`（flat config，不用 next lint），再串 check-tokens、format:check、`gen-error-map --check` |
| Q-3 | CI / 生成物 | `gen-error-map` 读 `/workspace/laoji/design-v7` 和 `PRD-v2.7.md`，仓库内不复制（规范 §1），CI 里没有这些文件 | 优先读仓库 `docs/spec/错误码-UI对照表.md` 与 `docs/spec/PRD-v2.7.md`。TODO(FE-1)：架构师尚未放入，暂保留仓库外路径；来源不存在时 `--check` 跳过比对并打印 TODO，生成物仍以入库文件为准 |
| Q-4 | openapi | 一轮时 `info.version` 仍为 2.2.0 | 2.3.0 已在 `api/openapi.yaml`，已重新 `pnpm gen:api` / `gen:mocks` |
| Q-5 | openapi | 一轮时 `x-error-codes` 没列 GONE | 2.3.0 已收录 GONE 410，mock 路由按该表生成 |
| Q-6 | openapi | `StepStatus.breakdown` 枚举没有 `skipped`；岗位卡 `phase` 只有四态，没有「未受理」 | 重试只看 `phase=awaiting_retry`（`canRetryJobCard`）。未受理的卡用 `done`（没有可重试的失败步）。步骤 1 失败为 `failed`，不可重试此步 |
| Q-7 | openapi / PRD 附录 D | 公共属性里的 device、browser 仍不在 `ctx`，props 按事件名白名单过滤 | `ctx` 已按 openapi 2.3.0 发送 `{ page, app_version, session_id }`。device / browser 仍只在事件白名单允许时进 props |
| Q-8 | PRD 附录 F | `quota.warn80` / `quota.exhausted` 的 `{功能}` 没有给出 key→中文名的对照 | 临时用 `QUOTA_LABEL`（问答 / AI 整理 / 岗位解析 / 押题 / PPT 生成 / 导出），请产品定稿 |
| Q-9 | 对照表 | 红字没有专门的红色 token（design-v7 :root 里没有 danger/red） | 先用 `--pink-deep`，请 UI 确认 |
| Q-10 | 对照表 | QUOTA_EXCEEDED 有两种提示方式（按钮置灰 + hover，或已点击后 toast），表里没有给出机器可读的字段 | `handleApiError` 把这类错误当作「已点击」，统一 toast |
| Q-11 | 会话 | FE2-疑问裁定 B5「同源 cookie」与 openapi `/auth/verify` 响应体仍返回 `session`（含 refresh_token）不一致；openapi `/auth/refresh` 说明已改为 httpOnly cookie，前端只在内存里存 access token | client 用 `credentials: same-origin` 加内存 Bearer；refresh 不带 body |
| Q-12 | 目录 | 有人往 `src/lib/server/**` 写过服务端代码，规范要求放在 `src/server/**` | 未动，请后端迁移 |
| Q-13 | 协作 | 我在 17:29 对整个 web 目录跑过一次 `prettier --write`，顺带重排了当时 FE-2 和后端文件的格式（只改格式）。之后只对自己的文件跑 | 请相关同学知悉 |
| Q-14 | 资产 | `public/assets` 从 design-v7 复制了 19 张 PNG（约 9.9MB），偏大 | 建议 UI 出压缩版 |
