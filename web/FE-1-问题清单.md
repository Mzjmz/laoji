# FE-1 问题清单（文档冲突 / 待裁定，前端未自行拍板）

记录：opcs-前端开发（FE-A），2026-10-23（北京时间）

| # | 涉及 | 问题 | 前端当前处理 |
|---|---|---|---|
| Q-1 | CI | `ops/.github/workflows/ci.yml` 初稿迁移目录是 `db/migrations`，`app/.github/workflows/ci.yml` 和开发规范 §6 是 `supabase/migrations`；架构师群消息曾说 `/workspace/laoji/db/migrations` | 不涉及前端，按 app 内 CI 为准 |
| Q-2 | 开发规范 §3 | `lint` 写的是 `next lint --max-warnings 0 && check-tokens`；`next lint` 在 Next 15.5 已弃用（Next 16 移除） | 收尾改为 `eslint . --max-warnings 0`（flat config，不用 next lint），再串 check-tokens、format:check、`gen-error-map --check` |
| Q-3 | CI / 生成物 | `gen-error-map` 读 `/workspace/laoji/design-v7` 和 `PRD-v2.7.md`，仓库内不复制（规范 §1），CI 里没有这些文件 | 优先读仓库 `docs/spec/错误码-UI对照表.md` 与 `docs/spec/PRD-v2.7.md`。TODO(FE-1)：架构师尚未放入，暂保留仓库外路径；来源不存在时 `--check` 跳过比对并打印 TODO，生成物仍以入库文件为准 |
| Q-4 | openapi | `info.version` 仍为 2.2.0，但技术方案已到 v2.2.2，openapi 也改过（excerpt、duplicates、warn80 等） | 已按当前文件重新 `pnpm gen`；请架构师升级版本号 |
| Q-5 | openapi | `Error.code` 枚举里有 `GONE`，`x-error-codes` 没列 GONE | mock 里 GONE 按 410 处理 |
| Q-6 | openapi | `StepStatus.breakdown` 枚举没有 `skipped`；JobCard 不返回预留的 `phase`（running/awaiting_retry），前端分不清「可重试此步」和「过了受理日」，只能等 409 RETRY_EXPIRED | 按 analyze_status=partial 显示「重试此步」，靠错误码兜底 |
| Q-7 | openapi / PRD 附录 D | 公共属性 session_id、device、browser、app_version 在 `EventInput` 中没有字段，props 又按事件名白名单过滤 | 请求体自动加 `ctx: { page, app_version, session_id }`，不写入 props。openapi 仍无该字段（本次不做 openapi 2.3.0）。device / browser 仍只在事件白名单允许时进 props |
| Q-8 | PRD 附录 F | `quota.warn80` / `quota.exhausted` 的 `{功能}` 没有给出 key→中文名的对照 | 临时用 `QUOTA_LABEL`（问答 / AI 整理 / 岗位解析 / 押题 / PPT 生成 / 导出），请产品定稿 |
| Q-9 | 对照表 | 红字没有专门的红色 token（design-v7 :root 里没有 danger/red） | 先用 `--pink-deep`，请 UI 确认 |
| Q-10 | 对照表 | QUOTA_EXCEEDED 有两种提示方式（按钮置灰 + hover，或已点击后 toast），表里没有给出机器可读的字段 | `handleApiError` 把这类错误当作「已点击」，统一 toast |
| Q-11 | 会话 | FE2-疑问裁定 B5「同源 cookie」与 openapi `/auth/verify` 响应体仍返回 `session`（含 refresh_token）不一致；openapi `/auth/refresh` 说明已改为 httpOnly cookie，前端只在内存里存 access token | client 用 `credentials: same-origin` 加内存 Bearer；refresh 不带 body |
| Q-12 | 目录 | 有人往 `src/lib/server/**` 写过服务端代码，规范要求放在 `src/server/**` | 未动，请后端迁移 |
| Q-13 | 协作 | 我在 17:29 对整个 web 目录跑过一次 `prettier --write`，顺带重排了当时 FE-2 和后端文件的格式（只改格式）。之后只对自己的文件跑 | 请相关同学知悉 |
| Q-14 | 资产 | `public/assets` 从 design-v7 复制了 19 张 PNG（约 9.9MB），偏大 | 建议 UI 出压缩版 |
