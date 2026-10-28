# 岗位卡切 Supabase（PREP_REPO）

只改 staging 的环境变量。不改代码默认值，不加迁移，不写密钥。生产不要设 `PREP_REPO=supabase`。

内测没有真实用户的岗位卡。回退会丢掉内存里的卡，这是接受的。

本文不打开简历上传、不验收 J14/J17。`redact_status` 不在 0002 的 `job_card` 列上（见 `web/src/server/prep/repo/types.ts`）。缺列就停，不要补 0017。

## PREP_REPO 的含义

分批切换时，新旧仓储必须读同一份卡。环境变量 `PREP_REPO` 用来选仓储。代码默认保持 memory。等下面四组都进了要部署的版本，再只在 staging 把变量设为 supabase。

| 取值 | 行为 |
|---|---|
| 恰好 `supabase` | 该组路由用 `getPrepDeps(req).repo`。这是 `SupabaseJobCardRepo`，请求上的用户客户端，受 RLS 约束。查询仍带 `user_id`，并排除 `deleted_at` 非空的行。 |
| 未设置、空串、空白、`memory`，以及除此之外的任何值 | memory。测试注入优先，否则 `prepCardDb().repo`（本进程里的 `MemoryJobCardRepo`）。区分大小写：`Supabase` 不算。 |

`getPrepDeps` 自己不读这个变量。未合入的路由组即使变量已经是 supabase，仍写内存。只切一组就会一边写入、一边 404。

memory 的卡活在单个进程里。换实例、重新部署、进程重启，卡就没了，也不会出现在 `job_card` 表。supabase 写入 0002 已有列，换实例后还在。

不要把变量值打进日志。不要把 `SUPABASE_SERVICE_ROLE_KEY`、access token 或 JD 正文写进验收记录。

## 切换前提

四组全部合进本次 staging 要部署的提交之后才能改变量。少一组就停。PPT 的 `PptProjectRepo` 不读 `PREP_REPO`，不在前提里。

把代码默认值改成 supabase 是另一次改动，不在本文。那次要等本文的 staging 清单通过。

| 组名 | 合入标准 | 说明 |
|---|---|---|
| questions（押题） | `POST /job-cards/{jobCardId}/questions`、`PATCH /job-cards/{jobCardId}/questions/{questionId}` 在 supabase 时把 `getPrepDeps(req).repo` 传入 `questions-service`；memory 时仍是注入，否则 `prepCardDb().repo`。`setQuestionCards` 保留。 | 队列 Q26-01。文件：`questions-service.ts`、上述两份 `route.ts`。`flags.ts` 只有该 PR 需要透传 repo 时才改。 |
| cards（CRUD + getJobCard / view） | 下面五条都走同一套 `PREP_REPO` 分支，不再用 `prepCardDb().repo.rows`。 | 队列写的是「cards.ts、4 个路由」。当前 main 上是两份 `route.ts`、五条 HTTP。五条都要合入，删除不能留在内存。依赖未合的 Q24-02。可能还要老板已批的 redact 结论；没结论且必须新列时，这一组停，本文不迁移。 |
| checklist | `PATCH /job-cards/{jobCardId}/checklist` 与 `checklist.ts` 用 cards 组同一个 repo。勾选写入已有的 `plan_json.checklist`。 | 依赖 cards 组的 `getJobCard`。 |
| breakdown / match / pipeline / retry | `POST .../breakdown`、`POST .../match`、`POST .../retry`，以及 `breakdown.ts`、`pipeline.ts`、`match-service.ts`、`retry.ts`，supabase 时用用户客户端上的 `JobCardRepo`。 | 依赖 Q24-02 改过的 `pipeline.ts`、`match-service.ts`，以及 Q26-03（`breakdownCards()` 无注入时回落到同一份 repo）。Q26-03 只修内存 404，本身不是切 supabase。 |

cards 组的五条：

| 方法 | 路径 | 处理 |
|---|---|---|
| POST | `/api/v1/job-cards` | 建卡 |
| GET | `/api/v1/job-cards` | 列表 |
| GET | `/api/v1/job-cards/{jobCardId}` | `getJobCard`，响应经 `view` |
| PATCH | `/api/v1/job-cards/{jobCardId}` | 修改 |
| DELETE | `/api/v1/job-cards/{jobCardId}` | 软删除 |

合入核对（架构师）：在即将部署的树上检索。四组里每条岗位卡路由都要能根据 `PREP_REPO` 选仓储。仍只调用 `prepCardDb()` 或 `new MemoryJobCardRepo(` 的那一组，不算合入。`web/src/mocks` 与 `repo/memory.ts` 里的内存实现留下，不算未切换。

## staging 切换步骤

角色：架构师确认提交，后端确认库，运维改变量并部署。只做 staging。

1. 架构师确认上面四组都在本次部署的提交里。不在就停。
2. 后端在 staging 库确认对象还在。缺表、缺策略、缺下列用到的列，停。不要写迁移，不要执行 0017。

```sql
select to_regclass('public.job_card') as job_card;
select polname from pg_policy where polrelid = 'public.job_card'::regclass;
select value #>> '{}' as app_env from system_config where key = 'app_env';
```

`job_card` 必须有。策略里要有 `job_card_owner`（0005：`user_id = auth.uid()`，using 和 with check 都是）。`app_env` 必须是 `staging`，与服务端 `APP_ENV` 一致（见 `docs/ops/环境配置.md`）。

3. 运维只在 Vercel 的 staging（或承担 staging 的 Preview）环境设置 `PREP_REPO`，值为 `supabase`，无引号、无空格。Production 不添加。不写入 git，不写入 `.env` 进库。
4. 重新部署 staging，等全部实例都是这次部署。滚动期间新旧实例并存时不要验收：一个写表、一个写内存，验收会 404。
5. 按下一节做清单。任一项失败就回退，不要改代码默认值，不要在生产设置。

本地预演同样只设本机的 `PREP_REPO`，并保持 `APP_ENV=dev`。本机内存里的卡不能当成已经落库。

## 验证清单

两个已在邀请白名单里的内测账号，A 和 B，`auth.uid()` 不同。主机用当前 staging 的 API 根，路径前缀 `/api/v1`。请求头 `Authorization: Bearer` 使用该用户自己的 access token。记录里只留状态码、`code`、卡 id、`analyze_status`、`step_status`、`questions_status`、清单项 id、题目 id。不留 token，不留 `jd_text`。

本单不传 `resume_file_id`、不传 `self_intro`，这样不依赖脱敏列。`jd_text` 用不少于 50 字的虚构岗位描述。

押题开关默认关。`POST .../questions` 在 `feature_questions_enabled` 不是 true 时返回 403 `FEATURE_DISABLED`，这不算仓储失败，也不能算通过。只在 staging 库、验收窗口内改已有键，验完改回去。生产不要改。`test_config_override` 只有 `TEST_HOOKS_ENABLED=true` 且环境是 staging 或 dev 时才生效；本清单不靠它，也不要为了押题去打开测试钩子。

```sql
-- staging only. after the drill, set it back to false
update system_config set value = 'true'::jsonb where key = 'feature_questions_enabled';
select value from system_config where key = 'feature_questions_enabled';
```

按顺序做。前一步不是预期状态就停，不要继续删卡。

1. 建卡。A：`POST /job-cards`，正文至少含 `title` 和不少于 50 字的 `jd_text`。预期 201，记下 `id`。
2. 解析。A：`POST /job-cards/{id}/breakdown`。预期 202。然后 `GET /job-cards/{id}`，直到 `step_status.breakdown` 为 `ok`。步骤失败是模型或熔断问题，本单失败，先回退变量，不要改表。
3. 匹配。A：`POST /job-cards/{id}/match`。`analyze_status` 必须已是 `ready`，预期 202。不是 ready 则 409，本单失败。再 GET，`match` 对象在（无简历时 `basis` 可以是 `none`）。
4. 清单勾选。GET 的 `plan.checklist` 至少有一项，记下该项 `id` 和 `text`。A：`PATCH /job-cards/{id}/checklist`，正文 `{ "items": [ ... ] }`，把该项 `done` 设为 true，其余项原样带回。预期 200。再 GET，该项 `done` 仍为 true。
5. 押题。A：`POST /job-cards/{id}/questions`。预期 202，不是 403。GET 到 `questions` 里有题，记下第一题 `id`。A：`PATCH /job-cards/{id}/questions/{questionId}`，正文 `{ "status": "mastered" }`。预期 204。再 GET，该题状态还是 `mastered`。
6. 跨实例。重新部署一次 staging，或打到另一个实例，仍用 A 的 token GET 同一 id。预期 200，第 4 步的勾选和第 5 步的题目状态都还在。在 Supabase SQL 编辑器查下面的语句，应有一行，`deleted_at` 为空。查不到行说明仍在写内存，本单失败。不要用 service_role 的查询代替下一节的跨用户请求。

```sql
select id, analyze_status, questions_status, deleted_at
from job_card
where id = '<本次 id>';
```

7. RLS 跨用户。用 B 的 token 对同一 id 做这些请求，每一条都是 HTTP 404，响应 `code` 为 `NOT_FOUND`，不是 403：`GET /job-cards/{id}`、`PATCH .../checklist`、`POST .../breakdown`、`POST .../match`、`POST .../questions`、`DELETE /job-cards/{id}`。B 的 `GET /job-cards` 列表里没有这个 id。service_role 绕过 RLS，不能用来做这一步。
8. 删卡。A：`DELETE /job-cards/{id}`。预期 204。A 再 GET，404 `NOT_FOUND`。另一实例上 A 再 GET，同样 404。SQL 里该行还在，`deleted_at` 非空。

验完把押题开关改回：

```sql
update system_config set value = 'false'::jsonb where key = 'feature_questions_enabled';
```

## 回退

运维执行。生产没有设过 supabase，就没有生产回退。

1. 在 staging 把 `PREP_REPO` 改成 `memory`，或删掉该变量。未设置即 memory。
2. 重新部署全部 staging 实例。确认没有实例仍是 `supabase`。
3. 接受内存数据丢失。回退后的写入只在当前进程。换实例或进程重启后界面上没有。切换期间写入 `job_card` 的行留在库里，memory 模式不读它们，界面上也看不到。
4. 不删这些行，不改表，不回滚迁移，不写前滚修复。内测期没有真实用户数据，这份丢失接受。
5. 若验收改过 `feature_questions_enabled`，确认已经改回 jsonb `false`。

回退之后用 A 再建一张卡：接口可以 201，但 SQL 里不应出现这张新 id。出现则还有实例停在 supabase，回到第 2 步。
