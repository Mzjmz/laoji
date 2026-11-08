# Staging QA-4a 非 UI 验收 2026-11-08（T72-02）

按 `docs/qa/内测验收清单.md` 在 laoji-staging 跑非 UI 项。不修业务代码。不含密钥、token、签名 URL、简历正文、邮箱全文。

前一次 2026-11-07 23:42 被关机打断，未写结果。本次从干净工作树续跑。

## 元数据

| 项 | 值 |
|---|---|
| 窗口（北京） | 2026-11-08T19:05:22+08:00 → 19:07:37+08:00；补测清理/L3/连通约随后数分钟 |
| 网络 | 代理 `http://127.0.0.1:7897`；直连 `curl.exe --noproxy *` |
| Next.js | `http://127.0.0.1:3100`，APP_ENV=staging，监听 PID 12420（启动器 26556）。未另起、未停 |
| 会话 | `admin.createUser` + `signInWithPassword`。OTP 邮件 0 封 |
| 数据量 | 合成用户 3（A/B + L3 抛掷），空间 2、分类 2、条目 2、会话 3、岗位卡 API 2 + 库内 1、简历上传 4、头像 1、健康探测 80 次。全部按 id/tag 删除 |
| 库内 app_env | `staging`（只读） |
| Docker | Desktop 服务 Stopped。任务禁止启动。psql 客户端不可用 |

`.env.staging.local` 形状（无值）：anon=`sb_publishable`，service=`sb_secret`，url=`supabase-co`，db=pooler `ap-southeast-1`。文件里 `PREP_REPO` / `PPT_REPO` / `AUTH_USE_SUPABASE_OTP` / `TEST_HOOKS_ENABLED` / `CRON_SECRET` 均为 unset。

## 连通

`GET <SUPABASE_URL>/auth/v1/health`，只带 apikey 头文件（`wt/tmp-T72-01/t72-02-apikey.hdr`，结束后 `Test-Path` false）。

| 腿 | 次数 | 成功 | 成功率 | p50 | max |
|---|---|---|---|---|---|
| 代理 第一轮 | 20 | 18 | 0.90 | 0.310s | 0.597s |
| 直连 第一轮 | 20 | 18 | 0.90 | 0.311s | 3.345s |
| 代理 复测 | 20 | 20 | 1.00 | 0.296s | 0.351s |
| 直连 复测 | 20 | 19 | 0.95 | 0.306s | 0.334s |

失败码为 curl `000`（握手/超时），不是 4xx/5xx。直连可用。本项 **通过**（记录瞬时失败，不作为产品缺陷）。

`GET /login` 200，`GET /` 307 `/knowledge`，`GET /api/health` 与 `?deep=1` 均为 200。

## 逐项

状态：通过 / 失败 / 卡点 / 移交 QA-4c / 真实模型。

| 条目 | 状态 | 证据摘要 |
|---|---|---|
| 接口 401 | 通过 | 未带 token：`GET /quota` `/spaces` `/job-cards` `/me`、`POST /spaces` 均 401 `UNAUTHORIZED` |
| OTP 错误码 | 通过 | 坏邮箱 400 `VALIDATION_ERROR`；无协议 400 `TERMS_NOT_AGREED`；未邀请 403 `NOT_INVITED`（不发信）；未发码校验 400 `OTP_INVALID`。OTP 邮件 0 |
| `GET /config/public` | 通过 | 200，匿名。键 `wechat_login_enabled,terms_version,resume_upload_enabled,feature_questions_enabled`。`resume_upload_enabled=true` |
| 数据落库 | 通过（KB）；卡点（岗位卡/PPT 库） | 空间/分类/条目/会话 201 且 public 表有行。重名空间 409 `CONFLICT_NAME_EXISTS`。JD 短于 50 字 400 `VALIDATION_ERROR` field=`jd_text`。岗位卡/PPT API 201，**表内无行**（`PREP_REPO`/`PPT_REPO` unset，走进程内存） |
| 数据清理 | 通过 | 见文末计数。用户 delete 后 profile 0 残留。event 因 `ON DELETE SET NULL` 先余 14 行，已按本窗 id 删净 |
| L1 RLS API | 失败（1 条） | A 对 B 的 space PATCH、entry/conv/job GET、file DELETE、ppt GET 均为 404 `NOT_FOUND`。**B 对 A 的 PPT `download-link` 为 500 `INTERNAL_ERROR`**，见缺陷 D1。`GET /spaces` 不漏出 B |
| L1 RLS 直连 | 通过 | 用户 JWT 读对方 `space/category/entry/conversation/job_card/profile` 均 0 行。`system_config,llm_call_log,invite_whitelist,otp_send_log,otp_verify_attempt,quota_warn_log,test_config_override` 均为 `42501` |
| L2 Storage | 通过 | 脱敏成功：`file_deleted_at` 有值，原对象 404。解析失败 corrupt：本人 download 200（16 字节），B 404。10s 签名：当时 200，11s 后 400。生成 PPT 的 10 分钟现签见移交 |
| L3 配额读 | 通过 | `GET /quota` 六键。`jobprep_daily` used=0 reserved=0 limit=10 remaining=10。建卡不扣次 |
| L3 唯一预留 | 通过 | 库内插入 `job_card` 后第二条 `quota_reservation` status=reserved 返回 `23505`（`quota_reservation_active_uq`）。已删测试行 |
| L3 20 并发生成 | 移交 QA-4c / 真实模型 | 会调模型，本项不做 |
| L4 模型日志 | 移交 QA-4c / 真实模型 | 需 grok-4.7 |
| L5 / AC-09-28 | 移交 QA-4c / 真实模型 | 需书面同意的真实简历 |
| L6 迁移核对 | 卡点 | PostgREST `Accept-Profile: supabase_migrations` → 406。Docker 未开，不能 `docker exec … psql`。未改库。RESUME 称 0022 已由老板应用；本跑未能列出 version |
| L6 回滚/AI 失败 | 移交 QA-4c / 真实模型 | 运维 Promote + 真模型 |
| L11 删除失败样本 | 卡点 | `delete_attempts>0 AND file_deleted_at IS NULL` 计数 0。清单：无样本不能关闭 |
| AC-09-38b 损坏 PDF | 通过 | `POST /files` purpose=resume，`corrupt.pdf`=`%PDF-1.4 garbage` → 201，`parse_status=failed`，`parse_fail_reason=corrupt`，`redact_status=null`，`file_deleted_at` 空，本人 HEAD/download 200 |
| AC-09-38b 超时 | 卡点 | 没有能让抽文本超过 60s 的文件；未改超时常数 |
| AC-09-38b 扫描件 | 卡点 | 仅 `%PDF-` 头的短文件在 staging unpdf 上是 201 `corrupt`，不是 422 `SCANNED_PDF`。未改代码 |
| AC-09-38b 24h cron | 卡点 | `CRON_SECRET` unset，cron 错 Bearer → 503。满 24h 应扫行当时 0。未改他人 `created_at`，未调会扫全库的 cron |
| AC-OPS-1 非 UI | 通过（1–3） | 本用户 `resume_redact_result` 4 行：`parse_failed, parse_failed, ok, failed`。步骤 4–6 重试/J14 需模型或 UI → 移交 |
| AC-12-10 PPT 抽查 | 移交 QA-4c / 真实模型 | 需生成 + 老板看界面 |
| 配额/测试覆盖 | 通过（库）；卡点（HTTP 钩子） | `system_config.app_env=staging` 后，用户级 `test_config_override.entries_max=7`，`entries_max_value()` 对 A 返回 7、对 B 为 null。测完删除覆盖。Next 上 `TEST_HOOKS_ENABLED` 非 true：`PUT /api/internal/test/config` 404，未走 HTTP 钩子改 `qa_daily` |
| 上传错误码 | 通过 | `.docx` 415 `UNSUPPORTED_FILE_TYPE`。脱敏成功 201 `redact_status=ok`，`redacted_count=3`，原文件已删。全角电话 201 `redact_status=failed` `strong_rule_hit`，原文件已删。头像 PNG 200 |

`ppt_template` 未测越权（目录可读，不算越权）。`public_config` 匿名可读，不算越权。

## 缺陷

### D1 PPT `download-link` 在缺签名密钥时对跨用户返回 500

- 状态：失败（L1 一条）
- 环境：staging Next `PPT_REPO` unset 且 `PPT_DOWNLOAD_SIGN_SECRET` 空，走内存账本
- 复现：用户 B `POST /api/v1/ppt/projects/{A的项目id}/download-link`，Bearer 为 B。同进程内 A 刚 `POST /ppt/projects` 201
- 实际：500 `{ code: INTERNAL_ERROR }`
- 期望：404 `NOT_FOUND`（不透露是否存在）
- 代码：`reissuePptDownloadLink` 在查行/属主之前，若 secret 为空字符串即抛 500
- 本项不改业务代码。配齐 `PPT_REPO=supabase` 与签名密钥后应再测 supabase 路径

## 移交 QA-4c / 真实模型（不算失败）

L3 并发生成、L4 探针与 grok-4.7 reasoning、AC-09-7/28、L5、AC-12-10、L6 回滚与 AI 失败恢复、AC-OPS-1 步骤 4–6、生成 PPT 的 10 分钟现签与 11 分钟过期、需要老板看界面的条目。

## 卡点（配置 / 工具 / 样本）

1. Docker Desktop Stopped，不能用 `supabase_db_laoji` 跑只读 `schema_migrations`。PostgREST 不暴露该 schema（406）
2. staging 进程未设 `PREP_REPO=supabase`、`PPT_REPO=supabase`：岗位卡与 PPT 不落库
3. 未设 `CRON_SECRET`：内部 cron 503
4. 未设 `TEST_HOOKS_ENABLED=true`：测试钩子 HTTP 404。库内 `entries_max` 覆盖已测
5. 无 L11 删除失败样本
6. 无 60s 解析超时样本；扫描件构造未打出 `SCANNED_PDF`
7. 未调用 `cleanup_parse_failed`（避免扫到非本任务行；且 cron 密钥未配）

## 清理

| 表 | 跑前 | 跑后（含补测） |
|---|---|---|
| profile | 1 | 1 |
| space | 2 | 2 |
| category | 2 | 2 |
| entry | 10000 | 10000 |
| conversation | 0 | 0 |
| job_card | 0 | 0 |
| ppt_project | 0 | 0 |
| upload_file | 0 | 0 |
| event | 0 | 0 |
| quota_reservation | 1 | 1 |
| test_config_override | 0 | 0 |

合成用户 3，结束后 profile 残留 0。Storage `uploads` 测试对象已 remove。OTP 邮件 0。未改 `system_config`，未跑迁移，未改 Storage 桶配置。
