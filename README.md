# 老己

遇见自己，爱你老己

## 项目简介

老己是邀请制封闭内测产品：整理知识、面试准备、读书，一个账号全部打通。运营方：Mz。

本文只根据当前工作区里的代码、迁移和 `docs/` 编写。功能以代码为准。未上线、默认关闭或未能核实的项已标出。

## 功能介绍

主导航有四项：知识库、对话、读书、面试准备（`web/src/components/shell/AppShell.tsx`）。问老己在知识库右栏。设置在用户菜单里。

日限额写在 `quota_config`（迁移 `0003_quota_lifecycle.sql`），按 Asia/Shanghai 日切。种子为：问答 50、整理 30、岗位解析 10、押题 5、PPT 3、导出 5。只有成功才计次。

| 功能 | 简述 | 状态 | 开关或配置项 |
| --- | --- | --- | --- |
| 邮箱验证码登录 | 邮箱 OTP。不在邀请名单中的邮箱会被拒绝 | 已实现 | `AUTH_USE_SUPABASE_OTP`；表 `invite_whitelist` |
| 微信登录 | 登录页有按钮。点击只提示即将开放，不发微信请求 | 未上线 | `public_config.wechat_login_enabled`，迁移 `0004` 种子 `false` |
| 首次引导 | 选择岗位后建立空间和分类。可跳过 | 已实现 | 无独立功能开关 |
| 知识库 | 空间、分类、条目的录入、编辑和改分类 | 已实现 | `system_config.entries_max` 种子为 json `null`，表示不设硬顶 |
| AI 整理 | 整理或拆分，确认后才入库。可找回未确认结果 | 已实现 | `organize_daily` |
| 检索 | 关键词与向量混合检索 | 已实现 | `EMBEDDING_PROVIDER`，桌面版固定 `mock`，标签落在 `xai:v1@1024` |
| 问老己 | 知识库右栏问答，回答可带知识库引用 | 已实现 | 计入 `qa_daily` |
| 对话 | 通用会话，可选择是否使用知识库 | 已实现 | 计入 `qa_daily`；会话字段 `use_kb` |
| 读书 | 按书建立会话并整理笔记 | 已实现 | 读书对话计入 `qa_daily` |
| 读书查书、取书、贴链接 | 书源关闭时三个入口不联网，并返回降级结果 | 默认关闭 | `LAOJI_READING_SOURCES_ENABLED` 只有精确等于 `1` 才打开。公开字段 `reading_sources_enabled` 由服务端计算，不由 `public_config` 改写 |
| 读书沉淀进知识库 | 把读书内容整理进知识库 | 已实现 | `organize_daily` |
| PPT | 范围、大纲、模板、生成与下载。模板有糖果紫、水墨雅致、清爽蓝 | 已实现 | `ppt_daily`。`PPT_REPO` 未设为 `supabase` 时走内存账本；生产启动检查要求 `supabase` |
| 岗位卡与岗位解析 | 岗位卡、拆解、匹配度、备战清单。简历在服务端去个人信息 | 已实现 | `jobprep_daily`。`PREP_REPO` 规则与 `PPT_REPO` 相同。`system_config.job_cards_max` 种子 50 |
| 岗位真相局 | 岗位解析中的真相局段落 | 默认关闭 | `system_config.feature_p1_1b_enabled`，迁移 `0004` 种子 `false`。不为 `true` 时不生成，响应不含 `truth` |
| 面试策略 | 备战清单旁的策略段 | 默认关闭 | `system_config.feature_p1_1d_enabled`，种子 `false`。不为 `true` 时不生成，响应不含 `strategy` |
| 押题 | 按岗位卡生成面试题 | 默认关闭 | `system_config.feature_questions_enabled`，种子 `false`。代码默认也是 `false`（`web/src/server/testConfig/keys.ts`）。不为 `true` 时 `POST /api/v1/job-cards/{id}/questions` 返回 403 `FEATURE_DISABLED`，不预扣 `questions_daily`，不调模型。`GET /api/v1/config/public` 只读透出该布尔值 |
| 简历上传 | 解析后脱敏再保存。开关打开时可以上传 | 已实现 | `public_config.resume_upload_enabled`，种子 `true`。为 `false` 时新上传返回 403 `RESUME_UPLOAD_DISABLED` |
| 导出 Markdown | 把知识库打成 zip。设置里有「数据导出」 | 已实现 | `export_daily` |
| 设置与用量 | 昵称、头像、额度、协议、关于 | 已实现 | 无独立功能开关 |
| 注销账号 | 设置页确认后调用 `DELETE /api/v1/me` | 已实现 | 无独立功能开关 |
| 成就 | 页面只显示静态「即将开放」 | 未上线 | 无成就表，不记进度 |
| 模拟面试、面试辅助、面试复盘 | 面试准备里保持灰态 | 未上线 | 无对应 `feature_*` 键。文案键 `prep.coming_soon` |
| 全局日熔断 | 打开后，新的 AI 请求可因预算熔断 | 默认关闭 | `system_config.circuit_enabled` 种子 `false`。`daily_budget_usd` 种子 15，只在熔断打开时生效 |
| 桌面端 | Windows 窗口。启动时拉起本机数据库栈、内置网页和任务处理 | 已实现 | `desktop/server.json`、`desktop/host.json`。包版本 0.2.3 |
| grok-cli 桥接 | 桌面版经 bridge 队列，由本机 `tools/bridge-worker` 领取任务并调用 grok-cli（Grok Build）执行 | 已实现 | 桌面端 `desktop/src/server-config.ts` 固定 `LLM_PROVIDER=bridge`。作为服务端部署时，生产启动拒绝 `bridge`、`mock`，并拒绝非空的 `LLM_BRIDGE_URL`、`LLM_BRIDGE_TOKEN` |

公开配置只返回白名单字段：`wechat_login_enabled`、`terms_version`、`resume_upload_enabled`、`job_cards_max`、`resume_files_max`、`feature_questions_enabled`、`reading_sources_enabled`（`web/src/server/kb/services/config.ts`）。预算、熔断和日限额不在这个响应里。

`feature_p1_1b_enabled` 与 `feature_p1_1d_enabled` 不出现在公开配置里。

## 架构

页面和 HTTP API 都在 Next.js 里。`api/openapi.yaml` 是契约（当前 `info.version` 为 2.3.20），没有单独的 API 进程。浏览器不直连模型。业务读写走服务端；用户请求带登录态，受 Postgres RLS 约束。定时任务使用服务端密钥。

模型调用方式：桌面版通过 bridge 队列，由本机 worker 调用 grok-cli（Grok Build）执行。桌面端在 `desktop/src/server-config.ts` 固定 `LLM_PROVIDER=bridge`：服务端把任务写入 `bridge_job`，`tools/bridge-worker/worker.mjs` 领取后调用 grok-cli。`xai`、`openai`、`deepseek` 是服务端可选的对话适配器，由 `LLM_PROVIDER` 选择；服务端未设置 `LLM_PROVIDER` 时代码按 `xai` 处理。作为服务端部署时，生产启动会拒绝 `bridge`。

向量维度固定 1024。默认 mock/xai:v1@1024，可选 dashscope:v3@1024（需 DASHSCOPE_API_KEY，0033 建索引，上线前确认）。桌面端固定 `EMBEDDING_PROVIDER=mock`（`desktop/src/server-config.ts`）；服务端未设置 `EMBEDDING_PROVIDER` 时，非生产且没有 xAI 密钥用 mock，否则按 `xai`。mock 提供方不声明自己的标签，写入的标签落在路由默认的 `xai:v1@1024`（`web/src/server/llm/gateway.ts`）。设为 `dashscope` 时，`DashScopeProvider` 的标签固定为 `dashscope:v3@1024`，缺 `DASHSCOPE_API_KEY` 会报错。向量提供方还可选 `openai`。迁移 `0004` 的 `embedding_model` 种子仍是 `xai:v1@1024`，代码不读这个键。

```mermaid
flowchart LR
  user["使用者"]
  desktop["桌面端 desktop"]
  web["Web"]
  api["服务端 API"]
  bridge["bridge worker"]
  grok["grok-cli, Grok Build"]
  models["服务端可选适配器 xai, openai, deepseek"]
  embedDefault["默认向量 mock 或 xai v1, 1024 维"]
  embedDash["可选向量 dashscope v3, 1024 维"]
  sb["Supabase"]
  authn["Auth"]
  pg["Postgres 与 pgvector"]
  storage["Storage"]

  user --> desktop
  user --> web
  desktop --> web
  desktop --> api
  desktop --> bridge
  web --> api
  api --> sb
  sb --> authn
  sb --> pg
  sb --> storage
  api --> models
  api --> embedDefault
  api --> embedDash
  api --> bridge
  bridge --> grok
  embedDefault --> pg
  embedDash --> pg
```

向量索引：

- `0001_base_kb_conversation.sql` 在 `entry_embedding` 上建立部分 HNSW：`entry_embedding_xai_hnsw`，条件是 `model = 'xai:v1@1024'`，运算符 `vector_cosine_ops`，表达式为 1024 维。基线迁移被重放时会建上。默认的 mock 向量也按路由默认标签 `xai:v1@1024` 写入，因此落在这条索引上。
- `0033_entry_embedding_dashscope_hnsw.sql` 再建一条部分 HNSW：`entry_embedding_dashscope_hnsw`，条件是 `model = 'dashscope:v3@1024'`，同样是 1024 维余弦。不改列、不改约束、不改种子、不改检索函数。文件头写明：只在隔离库验收，生产库不执行，本文件只入库。
- 因此 `dashscope:v3@1024` 是可选项，上线前需确认。本地若完整重放 `supabase/migrations`，`0033` 会随其他正式迁移一起执行并建索引；它仍然只覆盖该 model 的行。

### 模块

| 目录 | 说明 |
| --- | --- |
| `api/` | OpenAPI 契约。前端用 `pnpm gen:api` 生成类型 |
| `desktop/` | Windows 桌面壳（Electron）。默认嵌入模式拉起本机数据库栈、Next 进程和 bridge worker |
| `docs/` | 开发、运维、测试和验收说明。产品文稿正文不在本工作区 |
| `eval/` | 岗位、注入等评测夹具和评分脚本 |
| `scripts/` | 迁移检查、本地数据库、试用和巡检脚本 |
| `supabase/` | 正式迁移、未执行草稿、本地 CLI 配置、冒烟 SQL |
| `test-fixtures/` | 评测样本 |
| `tools/bridge-worker/` | 无第三方依赖的领取进程，调用 grok-cli。生产不要启动 |
| `web/` | Next.js 页面、`/api` Route Handlers，以及 `web/src/server` 里的服务端逻辑 |

### 目录结构

只列到二级目录。

```text
.github/
  workflows/
api/
  openapi.yaml
desktop/
  assets/
  build/
  licenses/
  scripts/
  server/
  src/
docs/
  dev/
  ops/
  perf/
  qa/
  spec/
  test/
eval/
  fixtures/
  injection/
  prep/
scripts/
  fonts/
  local/
  ops/
  perf/
  qa/
  staging/
supabase/
  drafts/
  migrations/
  templates/
  tests/
test-fixtures/
  eval/
tools/
  bridge-worker/
web/
  e2e/
  e2e-local/
  public/
  scripts/
  src/
  tests/
docker-compose.yml
```

根上还有 `.gitattributes`、`.gitignore`。没有仓库根 `package.json`，也没有 `.nvmrc`。

## 安装运行

### 环境要求

| 工具 | 依据 |
| --- | --- |
| Node.js | `web/package.json` 的 `engines.node` 为 `>=22`。CI（`.github/workflows/ci.yml`）使用 22 |
| pnpm | `web/package.json` 的 `packageManager` 为 `pnpm@10.34.6`。CI 使用同一版本 |
| Docker | 根目录 `docker-compose.yml` 使用镜像 `pgvector/pgvector:pg15`，只给本机测试库。桌面端会按 `desktop/server.json` 拉起本机 Docker 引擎和一套命名栈 |
| Supabase CLI | CI 固定 `2.122.0`。`scripts/local/laoji-trial.ps1` 另写 `3.0.0`。日常以哪个为准尚未统一 |
| Postgres | `supabase/config.toml` 的 `major_version` 为 15，与上面的镜像一致 |
| 桌面构建 | `desktop/package.json` 使用 Electron `45.5.0`、electron-builder `26.18.0`。该文件没有 `engines` |

`desktop/package.json` 没有 `start` 脚本。打包脚本是 `pack` 与 `pack:dir`（Windows x64）。

### 依赖安装

Web 在 `web/` 安装。锁文件是 `web/pnpm-lock.yaml`。

```bash
cd web
pnpm install --frozen-lockfile
```

桌面端在 `desktop/`，锁文件是 `desktop/package-lock.json`。

```bash
cd desktop
npm install
```

`tools/bridge-worker` 没有自己的 `package.json`，用系统里的 Node 直接运行 `worker.mjs`。

### 环境变量

只列名称和用途。值放在本机环境或部署环境，不要写入仓库。`web/.env.example` 可以对照名称；不要把其中的占位或注释当成可提交的配置。

生产启动必填（`web/src/server/config/required-env.ts`）：`SUPABASE_URL`、`SUPABASE_ANON_KEY`、`SUPABASE_SERVICE_ROLE_KEY`、`CRON_SECRET`、`PPT_DOWNLOAD_SIGN_SECRET`。

生产启动还必须满足：`AUTH_USE_SUPABASE_OTP` 为 `true`，`PREP_REPO` 与 `PPT_REPO` 为 `supabase`。非生产（`APP_ENV` 恰好为 `staging` 或 `dev`，且 `VERCEL_ENV` 不是 `production`）不走这组生产门禁。未设置 `APP_ENV` 时按生产处理。

| 变量 | 用途 |
| --- | --- |
| `APP_ENV` | 运行环境。只有 `staging` 或 `dev` 且 `VERCEL_ENV` 不是 `production` 才算非生产 |
| `VERCEL_ENV` | 与 `APP_ENV` 一起判断是不是生产 |
| `NODE_ENV` | 框架常规变量。登录与生产门禁不拿它当环境开关 |
| `AUTH_USE_SUPABASE_OTP` | 是否走 Supabase 邮箱 OTP |
| `SUPABASE_URL` | Supabase API 地址 |
| `SUPABASE_ANON_KEY` | Supabase 匿名密钥 |
| `SUPABASE_SERVICE_ROLE_KEY` | 服务端密钥。只在服务端使用 |
| `CRON_SECRET` | `/api/internal/cron` 鉴权 |
| `PPT_DOWNLOAD_SIGN_SECRET` | PPT 下载签名 |
| `PREP_REPO` | 岗位数据放内存还是 Supabase |
| `PPT_REPO` | PPT 项目放内存还是 Supabase |
| `XAI_API_KEY` | xAI 密钥。生产在网关加载时检查 |
| `XAI_BASE_URL` | xAI 接口地址，可空则用代码缺省 |
| `LLM_PROVIDER` | 对话提供方。接受 `xai`、`openai`、`deepseek`、`bridge`、`mock`，服务端未设置时按 `xai` 处理；桌面端固定 `bridge`。`xai`、`openai`、`deepseek` 为服务端可选适配器。生产拒绝 `bridge`、`mock`、`dashscope` |
| `EMBEDDING_PROVIDER` | 向量提供方。接受 `xai`、`openai`、`dashscope`、`mock`，桌面端固定 `mock`；服务端未设置时，非生产且无 xAI 密钥用 `mock`，否则按 `xai`。生产拒绝 `mock`、`deepseek`、`bridge` |
| `LLM_MODE` | 设为 `mock` 时走模拟模型。生产拒绝 |
| `LLM_BRIDGE_URL` | bridge 领取地址。生产必须为空 |
| `LLM_BRIDGE_TOKEN` | bridge 领取与回传的令牌。生产非空则拒绝启动；非生产且对话提供方为 `bridge` 时必填 |
| `OPENAI_API_KEY` | 选中 openai 时必填 |
| `OPENAI_BASE_URL` | openai 兼容地址 |
| `OPENAI_MODEL_STANDARD` | openai 标准档模型名 |
| `OPENAI_MODEL_STRONG` | openai 强档模型名 |
| `DEEPSEEK_API_KEY` | 选中 deepseek 时必填 |
| `DEEPSEEK_BASE_URL` | deepseek 地址 |
| `DEEPSEEK_MODEL_STANDARD` | deepseek 标准档模型名 |
| `DEEPSEEK_MODEL_STRONG` | deepseek 强档模型名 |
| `DASHSCOPE_API_KEY` | `EMBEDDING_PROVIDER=dashscope` 时必填 |
| `DASHSCOPE_EMBED_BASE_URL` | 百炼向量地址，可空则用代码缺省 |
| `DASHSCOPE_EMBED_MODEL` | 百炼上游模型名，可空则用代码缺省。产品标签仍是 `dashscope:v3@1024` |
| `EMBEDDING_TEXT_PREFIX` | 向量文本前缀。未设置时再看 `system_config` |
| `LAOJI_READING_SOURCES_ENABLED` | 读书书源。只有精确等于 `1` 才联网 |
| `LAOJI_READING_EGRESS_ALLOW` | 读书出网测试开关，与书源开关互不推导。精确等于 `1` 才放行测试地址 |
| `LAOJI_DESKTOP_VERSION` | 读书请求标识里的版本。空则记为 unknown |
| `LAOJI_LOCAL_MAIL_URL` | 本机试用收件页地址。只接受本机 http |
| `LEGAL_EFFECTIVE_DATE` | 协议生效日期，格式为日期。缺失时用文案兜底，不编日期 |
| `NEXT_PUBLIC_API_BASE` | 浏览器请求的 API 前缀。缺省为站内 `/api/v1` |
| `NEXT_PUBLIC_API_MOCKING` | 设为 `enabled` 时浏览器走 MSW，不调外部模型 |
| `NEXT_PUBLIC_APP_VERSION` | 健康检查和埋点里的版本。缺省用 `web/package.json` 的 version |
| `NEXT_PUBLIC_TEST_HOOKS_ENABLED` | 前端是否暴露测试钩子。只有 `true` 才算打开 |
| `TEST_HOOKS_ENABLED` | 服务端测试钩子。仅非生产且值为 `true`。生产构建要求它为空 |
| `TEST_HOOKS_SECRET` | 测试钩子请求的密钥 |
| `MOCK_LLM_FAULT` | 测试钩子：模拟模型失败 |
| `MOCK_RETRIEVAL_SCORE` | 测试钩子：覆盖检索分数 |
| `MOCK_REDACT_SKIP` | 测试钩子：脱敏时跳过指定类别 |
| `TRIAL_OWNER_EMAILS` | 本地试用脚本从环境文件读取，写入本机邀请名单。不要提交真实邮箱 |
| `SUPABASE_DB_URL` | 本地试用脚本用来识别数据库连接 |
| `LAOJI_SUPABASE_PORT` | 本地试用脚本用来识别本机 Supabase 端口 |
| `LAOJI_BRIDGE_DIR` | 本地试用脚本里的桥接目录 |
| `BRIDGE_WORKER_ID` | worker 标识，缺省按进程号生成 |
| `BRIDGE_WT_DIR` | worker 的任务目录 |
| `BRIDGE_DEV_SLOTS` | worker 同时领取上限，缺省 6 |
| `GROK_BUILD_BIN` | grok-cli 可执行文件路径 |
| `GROK_BUILD_ARGS` | 覆盖 worker 默认参数的 JSON 数组 |
| `LAOJI_WEB_ORIGIN` | 桌面端外部模式下的页面来源，只接受本机来源 |
| `LAOJI_DESKTOP_EVIDENCE` | 桌面启动取证开关 |
| `LAOJI_DESKTOP_EVIDENCE_DIR` | 取证输出目录 |
| `LAOJI_DESKTOP_EVIDENCE_RUN` | 取证运行名 |
| `LAOJI_DESKTOP_EVIDENCE_EXIT` | 取证后退出 |

`LLM_BRIDGE_POLL_MS` 与 `LLM_BRIDGE_FALLBACK` 写在 `web/.env.example`。`web/src` 里没有找到读取它们的代码。

`NEXT_RUNTIME` 由 Next 注入，用来区分服务端运行时。

### 数据库迁移

正式迁移只放在 `supabase/migrations/`，文件名是四位编号加小写下划线。已合并的文件不改，变更用新的前滚迁移。

编号在 `0001` 到 `0024` 之后空出 `0025`–`0030`，然后是 `0031`、`0032`、`0033`。`scripts/check-migrations.sh` 把这些空号登记为允许的缺号：`0025`–`0027` 曾被其他分支占用；`0028`–`0030` 是读书草稿，文件在 `supabase/drafts/`，不在正式目录，重放不会执行它们。

应用方式：

- 检查命名和缺号：`bash scripts/check-migrations.sh supabase/migrations`
- CI：使用 Supabase CLI `2.122.0` 启动本地栈后执行 `supabase db reset`，再 `supabase db lint --level error`，然后在 `web` 里跑 `pnpm vitest run tests/db`
- 本机 Docker：`bash scripts/db-docker.sh up` 会启动 `docker-compose.yml` 里的库，按文件名重放正式迁移并跑冒烟。`reset` 删卷后重来，`down` 停容器并保留卷，`inspect` 只在已经启动的本机库上做只读检查

`supabase/drafts/` 里的 SQL 未进入正式迁移，不要当成已经上线的结构。

### 本地启动

1. 准备本机环境变量。本地开发把 `APP_ENV` 设为 `dev`。需要登录时同时打开 Supabase OTP，并准备好本机 Supabase 的地址和两把密钥。
2. 按上一节准备数据库。
3. 在 `web/` 执行 `pnpm dev`。终端会打印本机地址，用那个地址打开。
4. 只想看界面、不调外部模型时，把 `NEXT_PUBLIC_API_MOCKING` 设为 `enabled` 再执行 `pnpm dev`。
5. 桥接试用、桌面快捷方式的步骤写在 `docs/dev/local-trial.md` 和 `docs/试用说明.md`。bridge worker 的变量见 `tools/bridge-worker/README.md`。生产不要启动 worker。

桌面工程自身没有启动脚本。安装包用 `desktop/` 里的 `npm run pack` 或 `npm run pack:dir`。`server.json` 与 `host.json` 含本机路径和地址，本文不抄写。

### 测试命令

以下命令来自各 `package.json` 的 `scripts`。本文没有执行它们。

在 `web/`：

```bash
pnpm test
pnpm test --run
pnpm lint
pnpm typecheck
pnpm test:db
pnpm build
```

`test` 是 Vitest。CI 使用 `pnpm test --run`。`test:db` 会调用 `scripts/db-docker.sh up`。`build` 在 CI 里要求 `TEST_HOOKS_ENABLED` 为空。

在 `desktop/`：

```bash
npm run build
npm test
npm run lint
npm run typecheck
```

`test` 跑的是编译后的 `dist/` 里四个测试文件，所以先执行 `build`。

CI 另外还有这些命令（`.github/workflows/ci.yml`），它们不在 `package.json` 里：

```bash
pnpm exec playwright test
node scripts/check-no-service-role.mjs
node scripts/check-key-numbers.mjs
bash scripts/staging/deploy.test.sh
bash scripts/db-docker.test.sh
```

Playwright 在 CI 中先安装 Chromium 与 WebKit，并设置 `APP_ENV=dev`、`NEXT_PUBLIC_API_MOCKING=enabled`。

## 技术栈

| 层 | 技术 | 说明 |
| --- | --- | --- |
| 桌面 | Electron 45.5.0，electron-builder 26.18.0 | Windows 壳。版本号 0.2.3 |
| Web | Next.js 15（依赖 `^15.5.28`），React 19.3，TypeScript 5.9 | App Router。页面与 Route Handlers 在同一应用 |
| 界面 | Tailwind CSS 3.4，Radix Slot | `web/components.json` 与 `web/README.md` 还标明 shadcn/ui 风格的组件 |
| 客户端数据 | TanStack Query 5 | 请求缓存与轮询 |
| 契约与校验 | OpenAPI 3.1，openapi-typescript，zod 4.6 | 契约在 `api/openapi.yaml` |
| 后端数据 | Supabase JS 2.118，`@supabase/ssr` 0.12.7 | Auth、Postgres、Storage |
| 数据库 | Postgres 15，pgvector | 本地镜像 `pgvector/pgvector:pg15`。检索还有 `pg_trgm`（见基线迁移） |
| 对话模型 | 桌面版：bridge 队列 + 本机 worker 调用 grok-cli（Grok Build）。服务端可选适配器：xai、openai、deepseek | 代码路由：问答、对话、整理、匹配用 `grok-4.3`；岗位解析、押题、PPT 用 `grok-4.7`。服务端部署时非生产也可用 mock |
| 向量 | 1024 维。默认 mock/xai:v1@1024，可选 dashscope:v3@1024（需 DASHSCOPE_API_KEY，0033 建索引，上线前确认） | dashscope 只做向量。部分 HNSW 见上一节 |
| 简历 PDF | unpdf 1.9 | 抽文字层，并判断扫描件 |
| PPT 文件 | 服务端手写 OOXML，再用导出用的 zip | `web/src/server/ppt/render.ts`。当前 `web/package.json` 没有 PptxGenJS |
| 文本转换 | opencc-js 1.4 | 简繁转换 |
| 测试 | Vitest 5，Playwright 1.64，Testing Library，MSW 2 | 组件与接口以 MSW 为主；浏览器用例在 `web/e2e` |
| 包管理与 CI | pnpm 10.34.6，GitHub Actions | 桌面端使用 npm 锁文件。Node 要求见上 |

## 许可证

暂未选定。
