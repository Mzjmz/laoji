# 本地真实试用

在 `web` 目录启动。Supabase 只读进程环境。不打印密钥。端口占用时不杀进程。

```bash
rtk node ../scripts/local/trial.mjs --port 3001
```

登录页：`http://127.0.0.1:3001/login`
`SUPABASE_URL` 必须是本机 http 的 55321（127.0.0.1、localhost 或 `[::1]`）。还要有 `SUPABASE_ANON_KEY` 和 `SUPABASE_SERVICE_ROLE_KEY`。缺了只报变量名。Auth、REST、Storage 和 mailpit（55324）都要 200。云地址、staging（含 3100）和 production 直接拒绝。端口占用则退出，不杀进程。

`TRIAL_OWNER_EMAILS` 写在 gitignore 的 `web/.env.local`，逗号分隔。本机 URL 校验和 production 拒绝都通过之后，用 service role 对本机 `invite_whitelist` 做 upsert：邮箱去掉首尾空格并转小写，备注 `trial-owner`，已有行不改。成功输出 `whitelist: ok n`，邮箱打码成 `a***@domain`。`node ../scripts/local/trial.mjs --invite <email>` 插入一行，备注 `trial-invite`。`--invite-list` 只输出条数和打码邮箱。不提供删除。staging、云地址、55322 直连和 `APP_ENV=production` 拒绝，退出码 1，输出 `url: fail`，不发请求。云端加人仍按 `docs/ops/上线runbook.md` 第 6 节。

子进程固定 `APP_ENV=dev`、`AUTH_USE_SUPABASE_OTP=true`、`PREP_REPO=supabase`、`PPT_REPO=supabase`，`NEXT_PUBLIC_API_MOCKING` 为空。

默认要显式设置 `LLM_PROVIDER`（xai、openai 或 deepseek）、对应密钥和本机 `*_BASE_URL`。不会静默改用 Mock。`LLM_MODE=mock` 拒绝启动。接线测试加 `--fixture http://127.0.0.1:<端口>/v1`，上游必须是本机 http，输出标明「合成结果，只验证接线」。

`--bridge` 把 `LLM_PROVIDER` 设为 `bridge`。问答和对话各跑一个 Grok Build 任务（`bridge_job` 的 kind 为 `qa` 或 `chat`），可能要几分钟。向量固定 `EMBEDDING_PROVIDER=mock`（输出写 `embedding: mock`）。令牌只放在 gitignore 的 `web/.env.local`：没有 `LLM_BRIDGE_TOKEN` 时生成一次，已有则沿用，不打印、不放进命令行。`BRIDGE_DEV_SLOTS` 从同一文件读取，缺省 6。然后无窗口启动 `tools/bridge-worker/worker.mjs`。`LLM_BRIDGE_URL` 为本机试用端口，`BRIDGE_WT_DIR` 为 `D:\codeSpace\BigModel\laoji\wt\bridge-trial`。`POST /api/internal/bridge/claim` 返回 204 或 200 才算启动成功。`node ../scripts/local/trial.mjs --stop` 只结束这次记下的试用进程和桥接进程。桌面入口见 `docs/试用说明.md`。

桌面脚本读 status 时先去掉临时副本里的 `[inbucket]`，并把 `API_URL`、`ANON_KEY`、`SERVICE_ROLE_KEY` 映成 `SUPABASE_*`。PowerShell 5.1 的 Stop 下不直接调用 `npx supabase`。
`--bridge` 只从子进程去掉 `OPENAI_`、`XAI_`、`DEEPSEEK_` 的 `BASE_URL` 和 `API_KEY`，不改用户环境。探测失败时最多 3 次，间隔 1 秒。

## 合并门禁空库

每个合并门禁用自己的空库，用完即删。`scripts/local/gate-isodb.ps1 -Up -Name <id>` 在 `D:\codeSpace\BigModel\laoji\tmp\gate-isodb\<id>` 另起一套：复制本分支 `supabase/`，去掉 `[inbucket]`，改成启用的 `[local_smtp]`，项目 id 为 `gate-<id>`，端口从 56100–56999 的空闲端口里取。两路 `-Up` 先抢同一把端口锁，把选中的端口写进 `D:\codeSpace\BigModel\laoji\tmp\gate-isodb\.port-locks`，再放开锁，因此不会领到同一组端口。CLI 先读 `SUPABASE_CLI` 或 `GATE_ISODB_CLI`（文件存在才用），否则在 node 旁的 `_npx` 缓存里找 `supabase\dist\supabase.js`；扫描结果含脚本里的默认路径时用默认路径，否则用最新发现的文件，都没有再用默认路径。标准输出是键名、API 端口、邮件端口、`GATE_DB_CONTAINER`、数据库容器名和数据库端口。值在同目录 `.env.gate`（gitignore 的 `.env*`，目录内另写 `.gitignore`），含 `DB_URL` 与 `MAILPIT_URL`。`-Down -Name <id>` 只对这个项目 id 执行 `stop --no-backup`，再删除临时目录。tests/db 不默认连试用库。

`--bridge` 把 `LLM_PROVIDER` 设为 `bridge`。问答和对话各跑一个 Grok Build 任务（`bridge_job` 的 kind 为 `qa` 或 `chat`），可能要几分钟。向量固定 `EMBEDDING_PROVIDER=mock`（输出写 `embedding: mock`）。令牌只放在 gitignore 的 `web/.env.local`：没有 `LLM_BRIDGE_TOKEN` 时生成一次，已有则沿用，不打印、不放进命令行。`BRIDGE_DEV_SLOTS` 从同一文件读取，缺省 6。然后无窗口启动 `tools/bridge-worker/worker.mjs`。`LLM_BRIDGE_URL` 为本机试用端口，`BRIDGE_WT_DIR` 为 `D:\codeSpace\BigModel\laoji\wt\bridge-trial`。`POST /api/internal/bridge/claim` 返回 204 或 200 才算启动成功。`node ../scripts/local/trial.mjs --stop` 只结束这次记下的试用进程和桥接进程。桌面入口见 `docs/试用说明.md`。
