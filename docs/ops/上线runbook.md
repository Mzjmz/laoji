# 上线 runbook

内测上线用。每一节都写步骤和负责角色。全文不写任何密钥的值。生产上的部署、改配置、恢复数据，先由总控PM报老板批准（开发规范 §11）。数据库核对只读。缺表、缺列、缺版本时停下，交给 L1，不在本文执行迁移，不 `db push`，不 `db reset`，不改已合并的迁移文件。

关联：`docs/ops/环境配置.md`、`docs/ops/回滚与恢复.md`、`docs/ops/仓库与推送.md`、`.github/workflows/daily.yml`、开发规范 §8 与 §11、PRD v2.7.10 §1.3、§2.3、§5 与附录 D。

## 1. 上线前检查

负责：运维核对，L1 确认迁移版本，总控PM 放行。

### 1.1 环境配置文档

1. 打开 `docs/ops/环境配置.md`，做完「各环境设置」「核对」和「上线清单」。负责：运维。
2. 生产库 `system_config.app_env` 为 `production`。staging 为 `staging`，本地为 `dev`。值是 jsonb 字符串。服务端 `APP_ENV` 与库内一致。未设或未知值按生产处理。`NODE_ENV` 不参与。负责：运维。
3. 生产登录设置 `AUTH_USE_SUPABASE_OTP=true`（启动检查要求该值恰好是 `true`），并在 Supabase 配好邮件发送。部署后打开登录页请求一次验证码，响应不是 500。负责：运维。
4. Storage 里桶 `avatars` 存在，且 `public` 为 false。负责：运维。

### 1.2 TEST_HOOKS 与 API_MOCKING 为空

生产 Vercel 上两项都为空（未设置或空串）。负责：运维。

| 本文说的名字 | 变量名 | 生产要求 |
|---|---|---|
| TEST_HOOKS | `TEST_HOOKS_ENABLED` | 空。`VERCEL_ENV=production` 且值为 `true` 时构建失败 |
| API_MOCKING | `NEXT_PUBLIC_API_MOCKING` | 空。`enabled` 只用于本地 MSW 和 Playwright |

`NEXT_PUBLIC_TEST_HOOKS_ENABLED` 在构建时从 `TEST_HOOKS_ENABLED` 写入，生产构建保持为空。`TEST_HOOKS_SECRET` 不必出现在生产。`TEST_HOOKS_ENABLED` 不是精确的 `true`，或环境按生产处理时，测试覆盖不生效。

核对时只看变量名和是否为空，不把值复制到工单。CI 的生产构建同样在 `TEST_HOOKS_ENABLED` 为空时执行 build。负责：运维。

### 1.3 环境变量清单（只列名字）

生产进程启动必填。缺一个，或只含空白，进程拒绝启动，报错里只有变量名：

- `SUPABASE_URL`
- `SUPABASE_ANON_KEY`
- `SUPABASE_SERVICE_ROLE_KEY`
- `CRON_SECRET`
- `PPT_DOWNLOAD_SIGN_SECRET`

生产进程启动时，下列变量必须恰好等于期望值，否则拒绝启动。报错只列变量名和期望值，不打印实际值。`APP_ENV` 恰好为 `staging` 或 `dev`，且 `VERCEL_ENV` 不是 `production` 时不拦截。

- `AUTH_USE_SUPABASE_OTP` 必须为 `true`
- `PREP_REPO` 必须为 `supabase`
- `PPT_REPO` 必须为 `supabase`

`PREP_REPO` 和 `PPT_REPO` 只能在 Q27-09、Q28-07、Q30-02 都已合入，并且 staging 已按 Q26-05 runbook（`docs/ops/岗位卡切Supabase.md`）验证通过之后，才在生产设为 `supabase`。未到这一步时不要在生产打开这两项。Q26-05 成文时写的是生产不要设 `PREP_REPO`；本清单的启动检查要求生产为 `supabase`，设置时机以上面三项合入且 staging 验证通过为准。

同时核对：

- `XAI_API_KEY`：生产必须设置。未设置、空串或空白时，网关在加载时失败，不退回 MockProvider。dev / test 不设密钥仍走 MockProvider。
- `SUPABASE_SERVICE_ROLE_KEY` 不得加 `NEXT_PUBLIC_` 前缀。`SUPABASE_ANON_KEY` 是上面的启动必填项，给服务端会话客户端使用。
- `APP_ENV`：生产不设成 `staging` 或 `dev`。
- `RESEND_API_KEY`：开发规范 §8 的发信密钥。登录验证码走 Supabase OTP。只有发信路径确实用 Resend 时才设置。

GitHub Environment 按 staging、prod 分开，供 `daily.yml` 使用：

- `vars.APP_URL`
- `secrets.CRON_SECRET`（与同一环境 Vercel 上的 `CRON_SECRET` 一致）
- `secrets.SUPABASE_DB_URL`
- `secrets.BACKUP_PASSPHRASE`

真值放 Vercel、GitHub Environment 或本地 `.env.local`。仓库只提交 `web/.env.example` 的键名。负责：运维。

### 1.4 迁移已应用到 0015（只读）

负责：L1 确认，运维复核。缺任一版本就停下，本手册不补迁移。

期望版本：0001、0002、0003、0004、0005、0006、0007、0008、0009、0010、0011、0012、0013、0014、0015。文件在 `supabase/migrations/`。

生产迁移清单不含 `0018_placeholder` 与 `0019_bridge_job`。`0019` 只允许在本地库和测试库执行，生产库不执行，部署不跑这份迁移。本机 worker 必须无窗口运行（不弹终端、不打开浏览器）；本任务不在生产启动 worker。

在 Supabase SQL Editor 用数据库所有者执行：

```sql
select version
  from supabase_migrations.schema_migrations
 order by version;
```

查不到这张表，或上面任一版本不在结果里：停下，交给 L1。

只读抽查。对象不存在同样停下，不要在这次操作里建：

```sql
select value #>> '{}' as app_env
  from system_config
 where key = 'app_env';

select id, public
  from storage.buckets
 where id = 'avatars';

select jobname, schedule
  from cron.job
 where jobname = 'quota_release_expired';
```

生产 `app_env` 为 `production`。`avatars.public` 为 false。`quota_release_expired` 的 schedule 为 `*/5 * * * *`（迁移 0007，配额释放，不在 daily.yml）。`cron.job` 不存在表示 0007 还没在这个 Supabase 项目执行，交给 L1。

### 1.5 部署

负责：架构师合并 main，运维部署。生产部署由总控PM报老板批准。

1. main 的 CI 已通过：迁移编号检查，web 的 lint、typecheck、test，以及 `TEST_HOOKS_ENABLED` 为空时的 build。
2. 第 1.4 节的只读核对已通过。
3. 在 Vercel 用该环境的变量发布这次 main。新进程在这次发布后才读到新变量。
4. 再按 `docs/ops/环境配置.md` 核对：库内 `app_env`、服务端 `APP_ENV`、登录发码不是 500、`avatars` 为 private、生产已设置 `XAI_API_KEY`（只确认已设置）。
5. 再确认生产 `TEST_HOOKS_ENABLED` 与 `NEXT_PUBLIC_API_MOCKING` 仍为空。

### 1.6 方案 A（老板电脑：启动、停止、回滚）

负责：运维。Next 跑在老板电脑上，不用 Vercel。参数、打印的命令和拒绝条件与 `scripts/staging/deploy.sh` 一致，步骤以 `docs/ops/回滚与恢复.md` 的「方案 A」小节为准。本节没有生产上的执行步骤。不写密钥的值。本文成文时不执行。

启动：

1. 在老板电脑上跑方案 A 的仓库根目录。`APP_ENV` 恰好为 `staging`。`VERCEL_ENV` 不是 `production`。`PROD_PROJECT_REF` 是 20 位小写字母或数字。`SUPABASE_URL`、`APP_URL`、`SUPABASE_DB_URL` 已设置，且都不包含 `PROD_PROJECT_REF`。不记录这些值。进程启动门禁仍按第 1.3 节。`APP_ENV` 恰好是 `staging` 且 `VERCEL_ENV` 不是 `production` 时，第 1.3 节写明不拦截那一组生产等式。
2. 先 dry-run，确认走方案 A，并且输出里没有 `vercel deploy`。二选一，与脚本相同：`scripts/staging/deploy.sh --plan-a`，或者设 `STAGING_HOST=local` 后运行 `scripts/staging/deploy.sh`（可以不带 `--plan-a`）。默认不执行。用法是 `scripts/staging/deploy.sh [--apply] [--plan-a]`。
3. 脚本打印的构建和启动必须是下面两条。dry-run 行首是 `dry-run:`，`--apply` 行首是 `apply:`。

```bash
npm --prefix web run build
APP_ENV=staging npm --prefix web run start
```

4. 在老板电脑上执行这两条。启动那条是前台进程。要记下 PID 时，在 bash 里把同一条放到后台，PID 是 `$!`：

```bash
APP_ENV=staging npm --prefix web run start &
echo $!
```

值班记录只留这个 PID 数字。

停止：

1. 只结束启动时记下的 PID。老板电脑：`taskkill /PID <PID> /T`。`<PID>` 换成那个数字。`/T` 只带上这个 PID 的子进程。
2. 不要加 `/IM`。不要按 `node`、`next` 或 `npm` 的进程名结束。PID 对不上就停下，不要改用按名字查找。
3. 不结束其他 PID。

回滚：

1. 确认上一版可用的完整 SHA。工作区不干净就停下。不 `git reset --hard`，不 `git clean`，不改 git 历史，不 push。
2. `git checkout <上一版可用的 SHA>`。尖括号换成那一版的 SHA。检出后是游离 HEAD。
3. `npm --prefix web run build`。
4. 按上面的停止步骤，用记下的 PID 结束正在跑的 Next。
5. 再执行 `APP_ENV=staging npm --prefix web run start`，记下新的 PID。
6. 健康检查：`node scripts/ops/health-check.mjs`。退出码 0，且输出里有 `health-check: pass`。用法是 `node scripts/ops/health-check.mjs [--dry]`。回滚核对用默认实查。`--dry` 不连接。脚本拒绝非本机的 `SUPABASE_URL` 或 `SUPABASE_DB_URL`。不把地址写成生产域名。表探针的 `LIMIT` 写在括号里，PostgreSQL 15 可以解析。实查失败时停下来看输出，不要改成按进程名停止，也不要执行迁移去绕过。
7. staging 迁移只前滚。任何远程迁移都要老板单独批准。未批准不执行。不 `db push`，不 `db reset`，不改已合并的迁移文件。构建和启动不包含迁移。脚本里的迁移步骤只调用 `bash scripts/check-migrations.sh supabase/migrations`。

`scripts/staging/deploy.sh --apply` 还会执行脚本里其余已打印的步骤，包括只读 SQL、发码探测，以及不会返回的启动命令。停止和健康检查不靠 `--apply`。不要对生产执行 `--apply`。

## 2. daily.yml

负责：运维。手动跑 prod 之前，总控PM报老板批准。

文件：`.github/workflows/daily.yml`。仓库 https://github.com/Mzjmz/laoji 。

定时 `0 19 * * *`（UTC），北京时间 03:00。定时运行没有 `inputs.env`，`environment` 是 staging，不会打到 prod。

- `cleanup`（上限 10 分钟）：依次 `POST $APP_URL/api/internal/cron?job=` `delete_originals`、`cleanup_parse_failed`、`reembed`、`purge_soft_deleted`。头为 `Authorization: Bearer` 加上该环境的 `CRON_SECRET`。
- `backup`（上限 20 分钟）：安装 postgresql-client 17，`pg_dump -Fc -n public`，用 `BACKUP_PASSPHRASE` 做 gpg 对称加密，上传工件 `db-backup`，保留 7 天。不含 Storage 文件。

`delete_originals` 同一次调用还会清扫过期 PPT 与导出。某一项抛错时另外两项仍会跑，HTTP 仍是 500。

`purge_soft_deleted` 由应用用 service_role 执行，按 entry、category、space 硬删 `deleted_at` 早于 30 天的行，每批最多 500 行。某一类抛错时另外两类仍会跑，HTTP 仍是 500。

手动触发：

1. GitHub → Actions → daily → Run workflow。负责：运维。
2. 选择含这份 workflow 的分支。上线后用 main。负责：运维。
3. 输入 `env`：`staging` 或 `prod`。留默认就是 staging。负责：运维。
4. 两个 job 都成功。cleanup 按上面列出的顺序逐项调用。backup 成功后工件名是 `db-backup`。负责：运维。
5. 只重跑 `purge_soft_deleted` 时，在该环境执行下面的命令。生产先由总控PM报老板批准。不要把 `CRON_SECRET` 写入值班记录。负责：运维。

```bash
curl -fsS --retry 3 -X POST "$APP_URL/api/internal/cron?job=purge_soft_deleted" \
  -H "Authorization: Bearer $CRON_SECRET"
```

排障时不记录请求头、连接串和口令。

| 现象 | 处理 | 负责 |
|---|---|---|
| cleanup 401 | GitHub Environment 的 `CRON_SECRET` 与该环境 Vercel 不一致，或请求没有 Bearer。改齐后重新部署应用，再重跑 workflow | 运维 |
| cleanup 503 | 应用没有配置 `CRON_SECRET`。补上变量并重新部署 | 运维 |
| cleanup 停在第一个失败的 job | 步骤使用 `curl -fsS`，非 0 即停，后面的 job 这一轮不会发。看失败 URL 里的 `job=`，修好后整段重跑 | 运维 |
| cleanup 500 | 任务内部失败。响应只有 code、message、jobs。按 job 名交给 L1 | 运维，升级 L1 |
| curl 找不到主机 | `vars.APP_URL` 为空或指错环境 | 运维 |
| backup 连不上库 | 项目已暂停（第 5 节），或 `SUPABASE_DB_URL` 已失效 | 运维 |
| gpg 失败 | `BACKUP_PASSPHRASE` 为空或与加密时不一致 | 运维 |
| pg_dump 报版本 | workflow 固定 17 客户端 | 运维 |

## 3. 处理 AI 熔断（daily_budget_usd）

负责：运营判断是否开启、15 美元是否仍合适；运维改 `system_config`；生产改配置由总控PM报老板审批。

- `circuit_enabled` 默认 false，`daily_budget_usd` 默认 15。熔断关闭时，这个数不限制花费。
- 仅当 `circuit_enabled` 为 true，且上海自然日 `llm_call_log` 当日花费达到 `daily_budget_usd` 时，新的 AI 请求在开始前失败：HTTP 503，`AI_CIRCUIT_OPEN`。这次不写 `llm_call_log`，不扣配额。已经开始的流式输出不中断。
- 全站 AI 入口显示维护文案（S35）。面试准备用 `prep.circuit_open`。已完成的内容仍可只读。
- 配置缓存约 5 秒。改配置不用发版。
- 事件名 `llm_circuit_open`，props 只有 `spent_usd`、`budget_usd`、`day`。同一实例、同一上海日，每 5 分钟最多 1 条。
- 打开熔断之前必须复核默认 15（PRD §2.3）。xAI 控制台若以后设月上限，产品日熔断应先于它触发。

步骤：

1. 只读看配置和当日花费。负责：运营。

```sql
select key, value
  from system_config
 where key in ('circuit_enabled', 'daily_budget_usd');

select coalesce(sum(cost_usd), 0) as spent_usd
  from llm_call_log
 where created_at >= (date_trunc('day', now() at time zone 'Asia/Shanghai')
                      at time zone 'Asia/Shanghai');
```

2. 对照事件 `llm_circuit_open`。导出时只留这三个 props。负责：运营。
3. 恢复用下面之一。生产须先批准。负责：运维。
   - 将 `circuit_enabled` 设为 false（内测默认）。
   - 将 `daily_budget_usd` 调到高于当日已花费。运营先写下复核结论。
   - 等到下一个上海自然日。开关仍为 true 时，次日再超阈值会再次熔断。
4. 关闭熔断的写法（金额以批准单为准）：负责：运维。

```sql
update system_config
   set value = 'false'::jsonb
 where key = 'circuit_enabled';
```

`daily_budget_usd` 的 value 是 jsonb 数字。改完用第 1 步再查一遍。值班记录写时间、操作人、键名、旧值、新值。

只读查看审计：`select id, table_name, op, row_key, user_id, old_value, new_value, db_role, actor_uid, changed_at from config_audit_log order by id desc;` 用 service_role 或库所有者。审计行永久保留，不清理。
远端执行 0024 需老板审批。不 `db push`，不 `migration up` 远端，不连 3100。

5. 排障时保持生产 `app_env` 为 production，保持 `TEST_HOOKS_ENABLED` 为空。负责：运维。

## 4. 轮换三把密钥

三把密钥是开发规范 §8 里的对外密钥：`XAI_API_KEY`、`SUPABASE_SERVICE_ROLE_KEY`、`RESEND_API_KEY`。负责：发现人立即报总控PM；运维执行轮换；生产轮换由总控PM报老板批准。值不进入仓库、日志、工单或聊天。

`CRON_SECRET`、`TEST_HOOKS_SECRET`、`PPT_DOWNLOAD_SIGN_SECRET`、`BACKUP_PASSPHRASE`，以及含口令的 `SUPABASE_DB_URL`，泄露时走同一顺序。

1. 停止转发旧值，并报总控PM。负责：发现人。
2. 在签发方生成新值：xAI 控制台、Supabase 的 service_role、Resend。负责：运维。
3. 先写入 staging 的 Vercel 环境变量并重新部署。只改变量、不重新部署时，旧进程仍用旧值。负责：运维。
4. 在 staging 确认登录发码不是 500，且进程能加载。不打印环境变量。负责：运维。
5. 生产重复第 3、4 步。负责：运维（批准之后）。
6. 新部署确认后，在签发方作废旧值。负责：运维。
7. 值班记录只留时间、变量名、操作人，抄送总控PM。负责：运维。

分项：

- `XAI_API_KEY`：生产缺失时网关在加载时失败。dev / test 不设密钥仍用 MockProvider。生产密钥不写入会提交的文件。
- `SUPABASE_SERVICE_ROLE_KEY`：只放服务端。作废旧值前，新部署已经能读 `system_config`。
- `RESEND_API_KEY`：登录 OTP 走 Supabase（`AUTH_USE_SUPABASE_OTP=true`）。轮换后由运营向自己的邮箱要一次验证码，确认不是 500。密钥不写入邮件模板。
- `CRON_SECRET`：Vercel 与对应 GitHub Environment 一起换。先部署应用，再改 GitHub secret，然后按第 2 节手动跑 staging 的 daily。401 表示两边还不一致。
- `BACKUP_PASSPHRASE`：已经上传的 `db-backup` 要用旧口令才能解开。旧口令留在密码库，直到这些工件过期（保留 7 天）。
- `SUPABASE_DB_URL`：数据库口令更换后同步 GitHub secret，否则 backup 失败。
- `TEST_HOOKS_SECRET`：只影响仍打开测试钩子的 staging。生产保持 `TEST_HOOKS_ENABLED` 为空。

## 5. Supabase 暂停后的恢复演练

负责：运维。对 prod 恢复之前，总控PM报老板批准。命令以 `docs/ops/回滚与恢复.md` 为准。

免费版长时间不活跃会暂停，平台侧没有自动备份。daily.yml 的每日 `pg_dump` 用来保活，并留下工件。

1. 在 Supabase 确认项目是否处于暂停。负责：运维。
2. 先在 staging 演练。负责：运维。staging 未开放前不执行演练，步骤见 `docs/ops/回滚与恢复.md`。
3. 按 `docs/ops/回滚与恢复.md` 第 3 节：下载 `db-backup` 工件，`gpg -d`，再 `pg_restore --clean --if-exists -n public` 到 staging。口令用这一次备份对应的 `BACKUP_PASSPHRASE`。负责：运维。
4. 演练结束后做第 1.4 节的只读核对（0015、`app_env`、`avatars`、pg_cron）。演练不执行新迁移。负责：运维查询，L1 看结果。
5. 记下耗时、操作人和结果，填 `docs/ops/回滚与恢复.md` 第 4 节。staging 未开放前不执行演练，该文只备操作说明。staging 开放后再按该文做完整演练。负责：运维。
6. staging 确认之后，prod 恢复仍要老板批准。负责：总控PM。
7. 项目恢复在线后，按第 2 节手动跑一次该环境的 daily，确认 cleanup 与 backup 都成功。负责：运维。

应用回滚：Vercel 上按 `docs/ops/回滚与恢复.md` 第 1 节，把上一版部署 Promote 为当前版本。负责：运维。生产操作须老板批准。方案 A 不走 Promote。老板电脑上的启动、停止和回滚见第 1.6 节，命令以该文的方案 A 小节为准。库的问题由 L1 写新的前滚修复迁移，不改已合并文件。负责：L1。见该文第 2 节。任何远程迁移都要老板单独批准。未批准不执行。

## 6. 把一个人加入白名单

负责：运营提交邮箱，运维写入。总控PM确认这次邀请仍在封闭内测内。

表 `invite_whitelist`（`email` 主键、`invited_at`、`note`）只给 service_role。anon / authenticated 没有策略。发码在频控之后查这张表，名单外返回 403 `NOT_INVITED`。

1. 运营给出邮箱和备注。去掉首尾空格并转小写，与登录口径一致。不在群里贴出整张名单。负责：运营。
2. 运维在 Supabase SQL Editor（数据库所有者）写入。把示例邮箱换成当事人的小写邮箱。负责：运维。

```sql
insert into invite_whitelist (email, note)
values (lower(trim('name@example.com')), '内测')
on conflict (email) do nothing;

select email, invited_at
  from invite_whitelist
 where email = lower(trim('name@example.com'));
```

3. 表约束要求存入的 email 等于 `lower(email)`。查询应返回一行。负责：运维。
4. 该用户勾选协议后请求验证码，应进入发码，而不是 403。频控仍在：同一邮箱每天 10 次，同一 IP 每小时 20 次，60 秒冷却。负责：运营。
5. 加人时保留白名单检查。关掉检查属于第 7 节。负责：运维。

## 7. 上线门禁

负责：总控PM 守门，老板批准公开上线。L1 与运维不执行未批准的改动。

关闭白名单就等于公开上线（PRD §5）。内测是海外部署（新加坡），AI 请求发往 xAI（美国），白名单封闭，不做 ICP 备案。

下面三件完成、并且老板批准之前，保持白名单检查，保留 `invite_whitelist`，名单外邮箱继续 403：

1. 备案模型或双模型。
2. ICP 备案。
3. 数据出境评估。

负责：总控PM收集证据。老板批准之后才交给 L1。本文不写关闭白名单的步骤。

邀请外部用户、人仍在白名单里，走另一条门禁（PRD §1.3，AC-G-14），与公开上线不是同一件事。全部 P0 验收通过、阻断清单全部关闭，并且同时满足：

1. AC-09-7 真实评测（防编造）通过。负责：测试。
2. 运营每天 10:00 的巡检（花费、余额、熔断配置、脱敏拒绝率）已有人执行。负责：运营。
3. L11 删除失败告警和余额监控有明确响应人（写在第 10 节）。负责：总控PM指定。

缺任何一条，就不邀请。负责：总控PM。

## 8. 健康检查（负责：运维）

接口：`GET /api/health`（`web/src/app/api/health/route.ts` → `web/src/server/health.ts` 的 `healthResponse`）。匿名，不带 `Authorization`，不在 `/api/v1` 下；`runtime = nodejs`，`force-dynamic`，响应头 `cache-control: no-store`。响应不含配置、环境变量或密钥。

| 请求 | 含义 | 正常 | 异常 |
|---|---|---|---|
| `GET /api/health` | 存活（进程在、路由可达），不查库 | 200 `{"status":"ok","version":"<NEXT_PUBLIC_APP_VERSION>"}` | 超时或非 200：应用没起来或部署失败 |
| `GET /api/health?deep=1` | 再用 anon 对 `public_config` 做一次 HEAD 查询（不读行） | 200，同上 | 503 `{"status":"unavailable"}` |

`version` 取 `NEXT_PUBLIC_APP_VERSION`，未设置时为空串。

```bash
# 存活
curl -sS -i https://<生产域名>/api/health
# 深度（查一次库）
curl -sS -i "https://<生产域名>/api/health?deep=1"
# 只看状态码
curl -sS -o /dev/null -w '%{http_code}\n' "https://<生产域名>/api/health?deep=1"
```

**deep=1 返回 503 的含义**：服务端连不上 Supabase，或 `SUPABASE_URL` / `SUPABASE_ANON_KEY` 缺失，或查询报错。服务端日志只有一行 `{"event":"health_db_unavailable"}`，不带上游错误原文。处理：
1. 先看不带 deep 的 `/api/health`：也失败，按部署问题处理（见第 1、7 节）。
2. 只有 deep=1 失败：到 Supabase 控制台看项目是否被暂停或不可达，按第 5 节恢复；同时核对部署环境里的 `SUPABASE_URL`、`SUPABASE_ANON_KEY`（第 1 节）。
3. 恢复后再跑一次上面的 curl，两条都应是 200。

**外部探活**：用外部 uptime 服务（或 GitHub Actions 定时任务）：
- `/api/health` 每 1 分钟一次，连续 3 次失败告警。
- `/api/health?deep=1` 每 5 分钟一次（每次会查一次库，不要更密），连续 2 次 503 告警。
- 告警发给值班人（第 10 节）。

负责：运维（探活配置与告警接收）；503 涉及数据库时由后端值班协助。

## 9. 监控

负责：运营每天 10:00（上海）巡检，异常报总控PM。运维看备份和暂停。只用只读查询。成本看板按附录 G-2 后期才启用，本文不建告警表。

| 项 | 怎么看 | 线 | 负责 |
|---|---|---|---|
| 昨日 AI 花费、人均 | `llm_call_log` 按上海日汇总 `cost_usd`、`user_id` | 超过 `daily_budget_usd` 的 80% | 运营 |
| xAI 余额 | xAI 控制台，人工看 | 低于大约 7 天用量 | 运营 |
| 熔断与预算 | `circuit_enabled`、`daily_budget_usd` | 与本次上线清单不一致（内测默认 false 与 15，已批准的变更除外） | 运营 |
| 脱敏拒绝率 | 事件 `resume_redact_result`：failed ÷（ok + failed） | 大于 10% 时复审规则 | 运营 |
| 解析失败率 | 同事件 parse_failed ÷ 全部 | 大于 15% | 运营 |
| 重试上限 | 事件 `prep_retry_limit`，按 scope | 同一用户连续 2 天 scope=user | 运营 |
| J14 免费重新生成 | 事件 `j14_free_regen_used` | 只看 | 运营 |
| 接口错误率 | `llm_call_log.ok` 为 false 的比例 | 大于 5% | 运营 |
| 删除失败 | L11 | 有一条就处理 | 第 10 节指定的人 |
| 迟到丢弃 | 事件 `late_result_discarded` | 只看 | 运营 |
| 存储 | Supabase 用量页 | 到 80% 报总控PM | 运维 |
| 备份与保活 | daily 的 backup，工件 `db-backup` | 失败或项目暂停 | 运维 |

昨日花费（只读）：

```sql
select (created_at at time zone 'Asia/Shanghai')::date as day,
       count(*) as calls,
       count(distinct user_id) as users,
       coalesce(sum(cost_usd), 0) as cost_usd
  from llm_call_log
 where created_at >= (date_trunc('day', now() at time zone 'Asia/Shanghai')
                      at time zone 'Asia/Shanghai') - interval '1 day'
   and created_at <  (date_trunc('day', now() at time zone 'Asia/Shanghai')
                      at time zone 'Asia/Shanghai')
 group by 1;
```

巡检存档按 PRD 放在 `ops/巡检/YYYY-MM-DD.md`（AC-OPS-2）。里面不写邮箱全文、简历、JD 或密钥。本任务不创建该目录。可用性目标 99% 不是验收项。

## 10. 值班联系人（占位）

负责：总控PM在邀请外部用户之前填上具体的人。未填时，不把 L11 和余额监控视为已有响应人。这里不写密钥、连接串或证件号。用户可见客服邮箱是 PRD 已拍板的 mzpppplz@163.com，它不是值班表。

| 角色 | 值班人 | 联系方式 | 升级给 |
|---|---|---|---|
| 运维 | （待填） | （待填） | 总控PM |
| L1 后端 | （待填） | （待填） | 架构师 |
| 运营 | （待填） | （待填） | 总控PM |
| 测试 | （待填） | （待填） | 总控PM |
| 总控PM | （待填） | （待填） | 老板 |
| L11 删除失败与余额 | （待填，具体的人） | （待填） | 总控PM |
