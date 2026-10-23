-- 任务: BE-1｜作者: opcs-后端开发｜日期: 2026-10-23
-- 目的: public_config/system_config/invite_whitelist、llm_call_log、event（schema v2.2 第 623–722 行原文）
-- 回滚: 前滚迁移 drop 对应表
-- B1：配置拆分
-- public_config：可公开给前端的开关（anon/authenticated 只读）
create table public_config (
  key   text primary key,
  value jsonb not null
);
insert into public_config values ('wechat_login_enabled','false'), ('terms_version','"2026-10-v1"'),
  ('resume_upload_enabled','true');  -- PRD v2.3：简历服务端脱敏后默认开放（跨境同意已取消）

-- system_config：敏感配置（model_routes、daily_budget_usd、embedding_model、价格表、检索阈值等），不建策略，仅 service_role
create table system_config (
  key   text primary key,
  value jsonb not null
);
insert into system_config values
  ('circuit_enabled','false'),
  ('feature_p1_1b_enabled','false'), ('feature_p1_1d_enabled','false'), ('feature_questions_enabled','false'),  -- P1 开关：关=后端不生成（R09）  -- PRD v2.3 §2.3：全局日熔断开关，MVP 默认关闭（AC-16-5）
  ('daily_budget_usd','15'),    -- 仅 circuit_enabled=true 时生效（老板定 $15，PRD v2.6）
  ('embedding_model','"xai:v1@1024"'),  -- 一期只用 xAI embedding；bge-small-zh 二期备选
  ('price_table','{"grok-4.3":{"in":1.25,"cached":0.20,"out":2.50},"grok-4.7":{"in":2.00,"cached":0.50,"out":6.00},"source":"https://docs.x.ai/developers/pricing","checked":"2026-10-22"}'),  -- USD/百万 token，<200k 档
  -- 【附录 G-2 后期启用】('cost_alert','{"per_user_daily_usd":1.5,"to":"ops"}'),
  ('job_step_retry_daily','3'),  -- 失败步重试每卡每天上限（PRD v2.3 §3 F09）
  ('job_step_retry_user_daily','10'),  -- 每用户每天失败步重试上限（v2.0）
  ('rag_no_basis_threshold','{"hybrid":0.35,"vector":0.45}');

-- invite_whitelist：封闭测试邀请白名单，不建策略，仅 service_role
create table invite_whitelist (
  email      text primary key check (email = lower(email)),
  invited_at timestamptz not null default now(),
  note       text
);

-- ========== AI 调用日志（成本核算） ==========
create table llm_call_log (
  id          bigserial primary key,
  user_id     uuid references auth.users(id) on delete set null,
  scene       text not null,   -- qa/chat/organize/job_analyze/job_match/job_plan/job_questions/ppt_outline（二期：interview_q/interview_eval/report）/ppt_content/title/embed
  model       text not null,
  reasoning   text,
  tokens_in   int not null default 0,
  tokens_cached int not null default 0,
  tokens_out  int not null default 0,
  cost_usd    numeric(10,6),
  latency_ms  int,
  ok          boolean not null,
  step        smallint check (step in (1,2,3)),   -- 技术评审 v2.2 OPS-3：岗位卡步骤号（非岗位卡场景为 null）
  counted     boolean not null default false,      -- 本次调用所属任务是否计入配额（步骤1失败/迟到丢弃=false）
  evidence_dropped int not null default 0,  -- PRD v2.2：输出后校验丢弃的证据数（不记正文）
  redacted_count   int not null default 0,  -- PRD v2.3：本次请求输入的脱敏替换数（简历 + 自述 + JD，不记内容）
  error       text,
  created_at  timestamptz not null default now()
);
create index llm_call_log_user_day on llm_call_log (user_id, created_at desc);
create index llm_call_log_step_day on llm_call_log (created_at desc) where step is not null;

-- ========== 【附录 G-2 后期启用】成本看板与单用户告警（PRD v2.3 一期不做；llm_call_log 成本字段保留，需要时事后 SQL 统计） ==========
-- -- 单用户花费看板（PRD v2.2 §2.3）：只读视图，仅 service_role；按 Asia/Shanghai 日期汇总，查询时 order by cost_usd desc
-- create view user_daily_cost as
-- select user_id,
--        (created_at at time zone 'Asia/Shanghai')::date as day,
--        count(*)                          as calls,
--        count(*) filter (where not ok)    as failed_calls,
--        sum(tokens_in)  as tokens_in, sum(tokens_cached) as tokens_cached, sum(tokens_out) as tokens_out,
--        coalesce(sum(cost_usd),0)::numeric(10,4) as cost_usd,
--        max(created_at) as last_call_at
--   from llm_call_log
--  where user_id is not null
--  group by user_id, (created_at at time zone 'Asia/Shanghai')::date;
-- revoke all on user_daily_cost from public, anon, authenticated;
--
-- -- $1.5 告警去重：每用户每天只发一次（主键冲突即已发）
-- create table cost_alert_log (
--   user_id  uuid not null references auth.users(id) on delete cascade,
--   day      date not null,
--   cost_usd numeric(10,4) not null,
--   sent_at  timestamptz not null default now(),
--   channel  text not null default 'email',
--   primary key (user_id, day)
-- );

-- ========== 埋点事件（轻量） ==========
create table event (
  id          bigserial primary key,
  user_id     uuid references auth.users(id) on delete set null,  -- 未登录事件（如微信按钮点击）可为空
  anon_id     text,                    -- 前端生成的匿名设备 id
  name        text not null check (name ~ '^[a-z][a-z0-9_]{1,63}$'),
  props       jsonb not null default '{}' check (pg_column_size(props) <= 4096),
  page        text,
  client_ts   timestamptz,
  created_at  timestamptz not null default now()
);
create index event_name_time_idx on event (name, created_at desc);
create index event_user_idx on event (user_id, created_at desc);
-- 一期必报事件：wechat_login_placeholder_click, export_md,
--   jobcard_create{source:paste|file, has_resume, has_self_intro, jd_len_bucket}, jd_analyze_done/jd_analyze_fail{duration_ms, skill_count, step; fail_reason},
--   skill_match_done{score_bucket, basis:resume|kb|self|none, gap_count, evidence_count}, questions_generate{question_count, generic},
--   question_expand/question_mark{category; status}, checklist_item_check, checklist_to_entry（PRD v2.2 附录 D；prep_phase2_click 已删除）
-- 禁止写入 JD / 简历 / 自述 / 题目文本（props 只放计数、枚举、分段；服务端白名单过滤 props 键）
-- 【二期】interview_report_export_md, interview_start, interview_finish

