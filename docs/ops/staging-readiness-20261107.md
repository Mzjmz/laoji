# Staging 就绪核对 2026-11-07

本项不执行迁移，不写库。psql 以 `set session characteristics as transaction read only;` 开始。本文不含密钥。样本在 `wt/staging-reach-20261107.md`。

## 门

1. laoji-staging，Free，Singapore。2026-11-07T23:07:01+08:00 `node scripts/staging/health-readonly.mjs`：`url-shape: supabase-co`，`db-shape: pooler`，`region: ap-southeast-1`，`auth-health: pass`。方案 A，老板 2026-11-07 15:53。
2. 主检出 `git check-ignore -v -- web/.env.staging.local` → `.gitignore:3:.env*`。`git status --ignored --short -- web/` 含 `!! web/.env.staging.local`。工作树没有该文件。头文件已删，`Test-Path` 为 false。
3. 未执行迁移。清单 `0001–0017,0021`，无 0018、0019、0020、0022。22:45、22:51、23:07 三次只读相同。批准：老板 16:36，总控PM 17:17。
4. 未改 SMTP。settings HTTP 200。`mailer_autoconfirm=false`，`disable_signup=false`，external email true。策略：团队成员，每小时不超过 2 封。

## 健康（23:07:01+08:00，退出码 1）

`tables: pass`：profile, space, entry, conversation, message, job_card, ppt_project, public_config, system_config。`pg-cron: pass`。`avatars: pass`。`app-env: fail production`（0009 种子，禁止 DML）。0007 可用，未改迁移。

## check-env（23:07，退出码 1）

缺 AUTH_USE_SUPABASE_OTP、CRON_SECRET、DEEPSEEK_*、EMBEDDING_PROVIDER、LLM_*、NODE_ENV、OPENAI_*、PPT_DOWNLOAD_SIGN_SECRET、PPT_REPO、PREP_REPO、VERCEL_ENV、XAI_API_KEY。23:07 另有 anon 与 service_role 的 key-prefix。23:21 合入 T73-02 后再跑，只剩这些缺失键。本项未改 `check-env.mjs`。

## Next

PID 18680，监听 34976，127.0.0.1:3100。`GET /` 307 `/knowledge`，`GET /login` 200。保持运行。
