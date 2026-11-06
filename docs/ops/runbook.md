# 运维 runbook（启动、开关、排障、回滚）

日常操作。上线核对、daily、熔断金额、白名单和健康检查细节仍以 `docs/ops/上线runbook.md` 为准。环境变量以 `docs/ops/环境配置.md` 为准。备份恢复和 Vercel 上把上一版 Promote 为当前版本，以 `docs/ops/回滚与恢复.md` 为准。本地库命令细节以 `docs/dev/docker-db.md` 为准。

本文不写密钥的值。值班记录只留时间、操作人、环境、键名和 jsonb 旧值新值。不留连接串、令牌、邮箱全文、JD 或简历。生产上的部署、改配置和恢复数据，先由总控PM报老板批准（开发规范 §11）。

本文成文时不执行其中任何一步：不启动、不停止、不改键、不演练、不对任何库执行迁移。

## 1. 启动与停止

负责：运维。生产部署另须总控PM报老板批准。

### 1.1 本地 Web

在 `web/` 目录。本机没有全局 pnpm，用 `npx -y pnpm@10.34.6`（`docs/ops/仓库与推送.md`）。本地 `.env.local` 设 `APP_ENV=dev`，键名对照 `web/.env.example`。该文件不入库。

`APP_ENV` 恰好是 `staging` 或 `dev`，且 `VERCEL_ENV` 不是 `production`，才算非生产。未设或未知值按生产处理。`NODE_ENV` 不参与。非生产才会跳过下面的生产启动门禁。对话提供方恰好为 `bridge` 时，非生产仍要有非空白的 `LLM_BRIDGE_TOKEN`，否则进程拒绝启动，报错只含变量名。提供方变量名见 `docs/ops/环境配置.md`。

```bash
cd web
npx -y pnpm@10.34.6 dev
```

浏览器走 MSW、不调外部模型时，同一目录：

```bash
NEXT_PUBLIC_API_MOCKING=enabled npx -y pnpm@10.34.6 dev
```

进程监听 Next 默认端口 3000，命令行另给 `--port` 时以命令行为准。终端里会打印实际 URL。端口已被别的工作占用时，停下来换一个空端口，不要结束别人的进程。

停止：在启动它的那个终端里结束该进程（Ctrl+C）。不按进程名结束，不结束别的项目。

本地生产形态（一般不用作日常开发）是先 `npx -y pnpm@10.34.6 build`，再 `npx -y pnpm@10.34.6 start`。这时若环境按生产处理，缺下面任一条件进程不会监听：

- 必填且非空白：`SUPABASE_URL`、`SUPABASE_ANON_KEY`、`SUPABASE_SERVICE_ROLE_KEY`、`CRON_SECRET`、`PPT_DOWNLOAD_SIGN_SECRET`
- 必须恰好等于：`AUTH_USE_SUPABASE_OTP=true`、`PREP_REPO=supabase`、`PPT_REPO=supabase`
- 生产拒绝：对话提供方为 `bridge` 或 `mock`；`EMBEDDING_PROVIDER` 为 `mock`、`deepseek` 或 `bridge`；`LLM_BRIDGE_URL` 非空（空串可以）；`LLM_MODE=mock`；`LLM_BRIDGE_TOKEN` 非空。对话提供方的变量名见 `docs/ops/环境配置.md`

报错只有三类前缀，后面是变量名；「必须等于」还带期望值，不带实际值：`Missing required environment variables:`、`Environment variables must equal:`、`Forbidden in production:`。`XAI_API_KEY` 不在这三类里。生产未设置、空串或空白时，网关在加载时失败，不退回 MockProvider。dev / test 不设该密钥仍走 MockProvider。

存活检查不查库：`GET /api/health` 为 200，体是 `{"status":"ok","version":"..."}`。`version` 来自 `NEXT_PUBLIC_APP_VERSION`，未设置时为空串。`GET /api/health?deep=1` 再用 anon 对 `public_config` 做一次 HEAD。连不上、缺 `SUPABASE_URL` / `SUPABASE_ANON_KEY`、或查询报错时为 503 `{"status":"unavailable"}`，日志只有 `{"event":"health_db_unavailable"}`。deep 查的是 Supabase 的 URL，不是第 1.2 节的 54329 端口。本地没配 Supabase 时 deep 为 503 是预期，存活接口仍应为 200。其余处理见上线 runbook 第 8 节。

### 1.2 本地 Docker Postgres

只动本仓库 `docker-compose.yml` 的 `pgvector/pgvector:pg15`，端口 `127.0.0.1:54329`。账号只给这个本地库，见 `docs/dev/docker-db.md`。`scripts/db-docker.sh` 忽略调用方的 `COMPOSE_FILE` 和 `COMPOSE_PROJECT_NAME`，并拒绝非本机 `DOCKER_HOST`。它不连别的库。

在仓库根目录：

| 命令 | 作用 |
|---|---|
| `bash scripts/db-docker.sh up` | 启动容器，在本地库重放已有迁移并跑冒烟。退出码 0 即这次启动通过 |
| `bash scripts/db-docker.sh down` | 停掉本项目的容器，保留数据卷 |
| `bash scripts/db-docker.sh reset` | 删掉本项目的数据卷后再 up。只在确定要清空这份本地库时用 |

`up` 会在本地库重放 `supabase/migrations/` 里已经存在的迁移。本文不新增迁移文件，也不把 `PSQL_URL` 指到 `127.0.0.1` / `localhost` 以外的主机。停止用 `down`。`reset` 不是停止。

不要用 `down` 或 `reset` 去停本机 Supabase CLI 的那一套容器。那一套不是这个 compose 项目。

### 1.3 已部署环境

启动就是按 `docs/ops/上线runbook.md` 第 1.5 节，在对应环境的 Vercel 上发布当前 main。新进程在这次发布后才读到新变量。发布后做该节的核对，并用第 8 节的两条健康检查。两条都是 200 才算这次启动完成。

本文不另写部署脚本的参数。

已部署环境没有单独的停止命令。要让当前这次发布不再接流量，走第 4 节。不在控制台删除 Vercel 项目。Supabase 项目暂停后的恢复见上线 runbook 第 5 节，不在这里当停止用。

## 2. feature_* 开关（仅 service_role）

负责：运维改已有键。生产改键先由总控PM报老板批准。缺行时停下，交给 L1，本文不插入新键。

三个键都在 `system_config`，迁移 0004 种入 jsonb 布尔 `false`。只有值恰好是 jsonb 布尔 `true` 才算打开。缺行、json null、字符串 `"true"` 都算关闭。

| 键 | 关闭时 |
|---|---|
| `feature_questions_enabled` | `POST /api/v1/job-cards/{id}/questions` 返回 403 `FEATURE_DISABLED`，`details.feature` 为该键名。不预扣 `questions_daily`，不调模型，不写 `questions_json`。入口为灰态，文案键 `prep.coming_soon` |
| `feature_p1_1b_enabled` | 新受理的岗位解析不生成真相局 |
| `feature_p1_1d_enabled` | 新受理的备战清单不生成面试策略 |

`system_config` 开启 RLS 且没有策略，并已从 `anon`、`authenticated` 收回全部权限（0005）。登录用户的 access token 和 anon key 改不了这些行。应用用服务端 `getServiceClient()`（`web/src/server/db/supabase.ts`，`SUPABASE_SERVICE_ROLE_KEY`）读取。该密钥不得加 `NEXT_PUBLIC_` 前缀，不得出现在浏览器、工单或日志里。

改值用 Supabase SQL Editor 里与上线 runbook 相同的数据库所有者会话（无策略的表上，所有者绕过 RLS），或用服务端已持有的 service_role。不要用用户 JWT。不要为了改开关打开 `TEST_HOOKS_ENABLED`。测试覆盖只在钩子打开且库内 `app_env` 恰好为 `staging` 或 `dev` 时叠在正式值上。生产保持 `TEST_HOOKS_ENABLED` 为空。

`resume_upload_enabled` 在 `public_config`，对应 403 `RESUME_UPLOAD_DISABLED`，不是 `feature_*`。`circuit_enabled` 的改法见上线 runbook 第 3 节。

先只读。`kind` 应为 `boolean`。行数不是 3 就停下，交给 L1。

```sql
select key, jsonb_typeof(value) as kind, value
  from system_config
 where key in (
   'feature_questions_enabled',
   'feature_p1_1b_enabled',
   'feature_p1_1d_enabled'
 )
 order by key;
```

一次只改一个已有键。下面以押题为例。打开用 `'true'::jsonb`，关闭用 `'false'::jsonb`。另外两键只替换 `where` 里的键名。

```sql
update system_config
   set value = 'false'::jsonb
 where key = 'feature_questions_enabled';
```

`UPDATE` 影响行数不是 1 就停下，不要再执行别的语句，交给 L1。然后用上面的只读查询核对。

生效范围：

- 押题看当前键，不看卡上的旧快照。`feature_questions_enabled` 走进程内缓存，约 60 秒（`CONFIG_TTL_MS`）。每个实例各算各的。改完等满 60 秒，或重新部署让进程重读，再验收。`GET /api/v1/config/public` 只只读透出这一个 `feature_*`，同一份缓存。另外两键不出现在这个响应里。
- `feature_p1_1b_enabled` 与 `feature_p1_1d_enabled` 每次读取直接查表，没有这 60 秒缓存。下一次新受理用新值。
- 受理时把当时的三个布尔写入该卡 `config_snapshot`。这一轮步骤 1–3 只读这份快照。改全局键不改写已有卡的快照，也不删除已经生成的 `questions_json`。进度是否把押题算进分母，看该卡快照里的 `feature_questions_enabled`。

验收只记状态码和 `code`。不记 JD。关闭押题时期望 403 `FEATURE_DISABLED`。打开后，这一次不再因为该开关返回 403；配额、频控或其它码仍可能出现。staging 上为验收临时打开的键，验完改回 `false`。生产默认保持关闭，除非批准单写明要开。

值班记录写时间、操作人、环境、键名、旧值、新值。

## 3. 常见错误码排查

负责：运维先按码归类。需要改表或改迁移时交给 L1。需要改熔断金额时交给运营，生产仍走批准。

公开错误体是扁平的 `{ code, message, details?, request_id }`。前端只按 `code` 分支。对照表是 `docs/spec/error-codes.md`（源自 `docs/spec/error-codes.json`）。文案键以该表为准。值班记录留 `request_id`、`code`、HTTP 状态和 `details` 里的 `field` / `reason` / `scope` / `key`。不留 `message` 以外的正文，不留请求体。`INTERNAL_ERROR` 的服务端日志只有 `request_id` 和 `code`。

启动失败（进程没监听）不是下表的 HTTP 码，回到第 1.1 节看那三类前缀。`GET /api/health?deep=1` 的 503 体是 `{"status":"unavailable"}`，没有 `code`，按上线 runbook 第 8 节。cron 的 401 / 503 / 500 按上线 runbook 第 2 节。

| code | HTTP | 先看什么 |
|---|---|---|
| `TERMS_NOT_AGREED` | 400 | 未勾选协议。文案键 `auth.terms_required` |
| `OTP_INVALID` | 400 | 验证码错误，`details` 里有剩余次数。文案键 `auth.code_wrong` |
| `OTP_EXPIRED` | 400 | `reason=invalidated` 为作废（`auth.code_invalidated`），否则过期（`auth.code_expired`） |
| `VALIDATION_ERROR` | 400 | `details.field` 与 `reason`。对上错误码表里的字段行，例如 JD 过短是 `prep.jd_too_short` |
| `UNAUTHORIZED` | 401 | 会话过期。文案键 `common.session_expired`，用户重新登录。不要为此轮换密钥 |
| `FEATURE_DISABLED` | 403 | `details.feature` 指向哪个 `feature_*`。按第 2 节看该键是不是 jsonb `true`，并算上押题的 60 秒缓存。这不是全站故障 |
| `RESUME_UPLOAD_DISABLED` | 403 | `public_config.resume_upload_enabled` 不是 `true`。与 `feature_*` 无关 |
| `NOT_INVITED` | 403 | 邮箱不在 `invite_whitelist`。加人见上线 runbook 第 6 节 |
| `ACCOUNT_DISABLED` | 403 | 账号停用。文案键 `auth.account_disabled` |
| `FORBIDDEN` | 403 | 界面按 `common.not_found` 展示，不透露资源是否存在 |
| `NOT_FOUND` | 404 | 没有这行，或 RLS 下看不到别人的行。跨用户也是 404，不是 403 |
| `CONFLICT_NAME_EXISTS` | 409 | 空间或分类重名 |
| `LIMIT_EXCEEDED` | 409 | 看 `details`：空间 20、岗位卡、分类、条目。文案键 `space.limit`、`prep.job_cards_full`、`category.limit`、`entry.limit` |
| `STATE_CONFLICT` | 409 | `reason=version_conflict` 为条目版本（`entry.version_conflict`）。其它状态冲突先刷新再重试 |
| `RETRY_EXPIRED` | 409 | 上一自然日开始的轮次不能再重试此步。文案键 `prep.retry_expired` |
| `TASK_IN_PROGRESS` | 409 | 同一张卡正在生成。文案键 `prep.task_in_progress`。不要连点 |
| `GONE` | 410 | `reason=entry_closed` 为 PPT 入口关闭（`ppt.link_expired`）；`reason=file_deleted` 为文件已清理（`ppt.file_deleted`）；导出链接为 `export.link_expired` |
| `PAYLOAD_TOO_LARGE` | 413 | 知识库文件 10MB，或头像 2MB（`profile.avatar_too_large`） |
| `UNSUPPORTED_FILE_TYPE` | 415 | 扩展名或魔数不符。文案键 `upload.bad_type` |
| `SCANNED_PDF` | 422 | 扫描版 PDF。知识库用 `upload.scanned_pdf`，简历用 `prep.resume_parse_failed` |
| `EXPORT_EMPTY` | 422 | 没有可导出的条目。文案键 `export.empty` |
| `EMAIL_SEND_FAILED` | 502 | 发码失败。文案键 `auth.send_failed`。生产核对 `AUTH_USE_SUPABASE_OTP` 恰好为 `true` 且 Supabase 邮件可用。这不是第 1.1 节的启动失败 |
| `AI_UPSTREAM_ERROR` | 502 | 上游失败。不计次。文案键按场景取 `prep.failed`、`qa.interrupted`、`ppt.failed`、`ai.failed` |
| `AI_CIRCUIT_OPEN` | 503 | 熔断开着且上海当日花费达到 `daily_budget_usd`。按上线 runbook 第 3 节。这次不写调用日志、不扣次 |
| `AI_TIMEOUT` | 504 | 超时。不计次。文案键 `prep.failed` 或 `organize.timeout` |
| `RATE_LIMITED` | 429 | 登录看冷却、邮箱日次、IP 小时次，文案键 `auth.rate_limited`。岗位准备为 `prep.too_fast` |
| `QUOTA_EXCEEDED` | 429 | `details` 里的额度键。次日上海 0 点恢复。文案键 `quota.exhausted`。`key=ppt_link_reissue` 时用 `ppt.link_limit`，不用额度用尽那句 |
| `RETRY_LIMIT` | 429 | `details.scope=card` 为 `prep.retry_limit_card`，`scope=user` 为 `prep.retry_limit_user`。上限键是 `job_step_retry_daily` 与 `job_step_retry_user_daily` |
| `INTERNAL_ERROR` | 500 | 用 `request_id` 对日志。日志没有请求体。重复出现再交给 L1 |

`RESUME_REDACT_FAILED` 不在公开错误码里。脱敏没去干净时，成功响应里 `redact_status=failed`，界面用 `prep.resume_redact_failed`。不要按 4xx 的 `code` 去找它。

未知 `code` 界面兜底 `common.error`。把 `request_id` 交给 L1，不要在库里改文案。

## 4. 回滚

负责：运维。生产回滚先由总控PM报老板批准。架构师合并 revert 的 PR。库的结构问题交给 L1。

回滚不改已合并的迁移文件，不 `db push`，不 `db reset`，不在本文执行任何迁移。数据恢复（下载 `db-backup`、解密、先在 staging `pg_restore`）以 `docs/ops/回滚与恢复.md` 为准，不在本节做。staging 未开放前不执行演练，该文只备操作说明。

### 4.1 应用：git revert 然后重新部署

坏的是一次应用发布时走这条。坏的是环境变量时，在该环境改回变量并重新部署；`git revert` 不会清掉 Vercel 上的变量。

1. `git fetch origin main`。SSL 失败只重试，不改代理，不改 git 配置。
2. 从已部署的 main 拉出新分支。不改写已推送分支的历史，不用 `--force`。
3. 一个坏提交：`git revert <sha>`。多个提交从新到旧逐个 revert，让后一个补丁仍能贴上。revert 提交说明写清原 sha。
4. 按 `docs/ops/仓库与推送.md` 推这条分支（不带 force）。架构师合并进 main。合并前 CI 通过。
5. 按上线 runbook 第 1.5 节，用合并后的 main 重新部署目标环境。滚动结束前不要验收：新旧实例会同时在。
6. `GET /api/health` 与 `GET /api/health?deep=1` 都是 200。再看当初促使回滚的那个 `code` 是否消失。记录时间、操作人、revert 的 sha、合并后的 sha。不记密钥。

上一版部署还在、需要先把流量切回去时，用 `docs/ops/回滚与恢复.md` 第 1 节的 Promote。生产 Promote 须老板批准。Promote 之后仍完成上面的 revert 并合并，避免下一次按 main 部署又把坏修订带回来。

### 4.2 库

已合并的迁移只前滚。要改结构时由 L1 写新的修复迁移，文件头写明回滚方式。本文不写那份 SQL，也不执行。

应用 revert 不把已经写入的行改回去。需要从 `db-backup` 恢复时走 `docs/ops/回滚与恢复.md` 第 3 节，先 staging，生产另批。staging 未开放前不执行演练。

### 4.3 本地 Docker 演练记录模板

演练只在本机 compose 库上做，用来熟悉第 1.2 节和第 4.1 节的顺序。不推送，不合并，不指向 staging 或生产，不新建迁移，不把 `PSQL_URL` 指到非本机。`up` 会在本地库重放已有迁移，这是 `scripts/db-docker.sh` 的既有行为，退出码 0 才算这一步通过。演练结束用 `down`，数据卷保留。不用 `reset`。

本文不代为执行。填好的记录不要提交进仓库。

1. 确认当前壳里没有生产用的 `SUPABASE_URL` 指向远程项目。有的话先换一个干净的终端，不要在那个壳里跑 `up`。
2. 记下 `git rev-parse HEAD`。从当前 main 建本地分支 `drill/rollback-YYYYMMDD`。不推送。
3. 在该分支上 `git revert` 一个用来演练的提交（优先选只改文档的提交）。不要把这个 revert 合并进 main。
4. 在仓库根目录 `bash scripts/db-docker.sh up`。记下开始、结束和退出码。非 0 则结论为不通过，然后 `down`，停。
5. 需要连同本地 Web 一起看时，按第 1.1 节以 `APP_ENV=dev` 启动，只记 `GET /api/health` 的状态码。不要用 deep=1 判断 54329 这只容器。
6. `bash scripts/db-docker.sh down`。确认本项目容器已停、卷还在。
7. 演练分支留在本地或自行删掉。不推送，不动 main。

把下面的空表抄出去填写。

```text
本地 Docker 回滚演练记录
日期（上海）：
操作人：
环境：local-docker
起始 commit：
演练分支：
revert 的 commit：
revert 产生的 commit：
docker up 开始：
docker up 结束：
docker up 退出码：
本地库：127.0.0.1:54329
是否指向远程库：否
是否新建迁移：否
是否对远程库执行迁移：否
本地 Web GET /api/health（可空）：
docker down 时间：
数据卷是否保留：是
结论：通过 / 不通过
备注：
```
