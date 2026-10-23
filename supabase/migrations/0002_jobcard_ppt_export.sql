-- 任务: BE-1｜作者: opcs-后端开发｜日期: 2026-10-23
-- 目的: 岗位卡 job_card、PPT、导出表（schema v2.2 第 246–445 行原文）
-- 回滚: 前滚迁移 drop 对应表；prod 不做破坏性回滚

-- ========== 【二期】模拟面试（v1.5 移至二期，原 DDL 以注释保留，二期启用时去掉行首 "-- "） ==========
-- -- ========== 模拟面试（PRD v1.1：无暂停、不续面；退出=已答≥1题→aborted 出报告，0题→cancelled 退次数；报告只导出 Markdown，计入 export_daily） ==========
-- create table interview_session (
--   id              uuid primary key default gen_random_uuid(),
--   user_id         uuid not null references auth.users(id) on delete cascade,
--   space_id        uuid not null references space(id),
--   category_ids    uuid[] not null default '{}',
--   difficulty      text not null check (difficulty in ('junior','mid','senior','mixed')),
--   question_count  int not null check (question_count between 3 and 10),
--   source_mode     text not null check (source_mode in ('mine','mine_plus_ai')),
--   status          interview_status not null default 'configuring',
--   current_seq     int not null default 1,
--   answered_count  int not null default 0 check (answered_count >= 0 and answered_count <= question_count),  -- B3
--   quota_refunded  boolean not null default false,  -- B3：0 题退出（cancelled）退回次数后置 true，AC-09-12 直接读此字段
--   total_score     numeric(3,1) check (total_score between 0 and 10),  -- 产品定：0–10 一位小数
--   report_status   text not null default 'none' check (report_status in ('none','generating','ready','failed')),  -- B3：PRD 统一为此四值
--   weak_categories jsonb,
--   started_at      timestamptz,
--   ended_at        timestamptz,
--   last_heartbeat_at timestamptz,          -- 30 分钟无心跳按退出处理（PRD v1.1）
--   created_at      timestamptz not null default now()
-- );
-- create index interview_user_idx on interview_session (user_id, created_at desc);
-- create index interview_heartbeat_idx on interview_session (last_heartbeat_at) where status = 'in_progress';
--
-- create table interview_question (
--   id          uuid primary key default gen_random_uuid(),
--   session_id  uuid not null references interview_session(id) on delete cascade,
--   user_id     uuid not null references auth.users(id) on delete cascade,
--   seq         int not null,
--   entry_id    uuid references entry(id) on delete set null,
--   category_id uuid,
--   question    text not null,
--   answer      text check (char_length(answer) <= 3000),
--   followups   jsonb not null default '[]' check (jsonb_array_length(followups) <= 2),
--   score       numeric(3,1) check (score between 0 and 10),  -- 产品定：0–10 一位小数
--   comment     jsonb,
--   skipped     boolean not null default false,
--   created_at  timestamptz not null default now(),
--   unique (session_id, seq)
-- );

-- ========== 面试前准备：岗位卡（对齐 PRD v2.2 F09 / 附录 C job_card） ==========
-- 岗位解析 = 三步串行：breakdown（步骤 1，4.7）→ match（步骤 2，4.3）→ plan（步骤 3：备战清单 + 策略，4.3）
-- 知识库只作辅助证据，不拦截；证据只存 ref_id（条目为 entry_id）+ quote（≤120 字校验片段），不复制全文
-- match_basis：resume=有简历；kb=无简历且知识库命中（与自述并存时取 kb，自述作补充证据）；self=无简历仅自述；none=三样都没有（不出分）
-- confidence（PRD §4.6）：normal / low；basis≠resume 必为 low；none 时为空
create table job_card (
  id                uuid primary key default gen_random_uuid(),
  user_id           uuid not null references auth.users(id) on delete cascade,
  title             text not null check (char_length(title) between 1 and 50),
  company           text check (char_length(company) <= 50),
  jd_text           text not null check (char_length(jd_text) between 50 and 20000),
  jd_file_id        uuid references upload_file(id) on delete set null,      -- upload_file.purpose='jd'
  resume_file_id    uuid references upload_file(id) on delete set null,      -- upload_file.purpose='resume'；需 resume_upload_enabled（默认 true）且 redact_status='ok'
  self_intro        text check (char_length(self_intro) <= 500),
  -- v2.1（PRD v2.6 P0-5 独立副本）：建卡时从 upload_file.resume_text_redacted 复制；删卡只删本快照，删简历不影响本快照
  resume_snapshot   text,
  -- v2.1（PRD v2.6 P0-3）J14 后免费重新生成每卡一次，原子置 true
  j14_free_regen_used boolean not null default false,
  -- v2.1（AC-G-18）受理时的开关与限额快照，本轮各步只读此快照；system_config 改动 60s 内只对新受理生效
  config_snapshot   jsonb check (config_snapshot is null or jsonb_typeof(config_snapshot) = 'object'),
  -- 状态机（PRD v2.2 §3 F09）
  step_status       jsonb not null default '{"breakdown":"pending","match":"pending","plan":"pending"}'
                    check (step_status ?& array['breakdown','match','plan']
                       and step_status->>'breakdown' in ('pending','running','ok','failed')
                       and step_status->>'match'     in ('pending','running','ok','failed','skipped')
                       and step_status->>'plan'      in ('pending','running','ok','failed','skipped')),
  analyze_status    text not null default 'none' check (analyze_status   in ('none','generating','partial','ready','failed')),
  questions_status  text not null default 'none' check (questions_status in ('none','generating','ready','failed')),
  -- 分数与置信（实列，与 match_json.score/basis/confidence 同步写入；score 由服务端按 §4.6 公式计算）
  match_score       smallint check (match_score between 0 and 100),
  match_basis       text check (match_basis in ('resume','kb','self','none')),
  confidence        text check (confidence in ('normal','low')),
  -- 生成结果（jsonb）
  breakdown_json    jsonb,   -- 步骤 1：拆解 + 真相局 + 技能权重（硬 70 / 软 30）
  match_json        jsonb,   -- 步骤 2：{score, confidence, basis, skills:[{name, level, evidence:[{type(resume/entry/self), ref_id, quote≤120}]}]}
  plan_json         jsonb,   -- 步骤 3：{checklist:[{id(uuid，服务端写入时生成，稳定；重新生成=新 id), text, done, target_category_id}], strategy:[{title, why, action, follow_up}]}
  questions_json    jsonb,   -- [{id, category, stem, skill, basis(resume/entry/jd), entry_ids, points, status}]
  generic_questions boolean not null default false,
  progress          smallint not null default 0 check (progress in (0,50,100)),
  stale             boolean not null default false,
  last_error        text,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  deleted_at        timestamptz,
  constraint job_card_score_basis_chk check (
       (match_basis is null and match_score is null and confidence is null)
    or (match_basis = 'none' and match_score is null and confidence is null)
    or (match_basis = 'resume' and match_score is not null and confidence is not null)
    or (match_basis in ('kb','self') and match_score is not null and confidence = 'low')),
  constraint job_card_json_chk check (
        (match_json is null or jsonb_typeof(match_json) = 'object')
    and (plan_json is null or (jsonb_typeof(plan_json) = 'object' and jsonb_typeof(coalesce(plan_json->'checklist','[]')) = 'array'))
    and (questions_json is null or jsonb_typeof(questions_json) = 'array')),
  -- analyze_status 与 step_status 一致（partial=步骤 1 ok 且步骤 2 或 3 为 failed/skipped，PRD v2.6）
  constraint job_card_status_chk check (
       (analyze_status = 'ready'   and step_status->>'breakdown'='ok' and step_status->>'match'='ok' and step_status->>'plan'='ok')
    or (analyze_status = 'partial' and step_status->>'breakdown'='ok' and (step_status->>'match' in ('failed','skipped') or step_status->>'plan' in ('failed','skipped')))  -- 步骤 2 failed 时步骤 3=skipped
    or (analyze_status = 'failed'  and step_status->>'breakdown'='failed')
    or analyze_status in ('none','generating'))
);
create index job_card_user_idx on job_card (user_id, updated_at desc) where deleted_at is null;
create index job_card_generating_idx on job_card (updated_at)
  where analyze_status = 'generating' or questions_status = 'generating';

-- v2.2（PRD v2.7 P0-2/4/5）配额预留生命周期（一轮 jobprep = 步骤 1–3 = 1 次配额）：
--   受理 quota_reserve → reserved（quota_usage.reserved+1），expires_at = 受理+15 分钟（固定，不续租）
--   步骤 1 失败 → released；步骤 2 ok → settled（used+1, reserved-1）；
--   步骤 2 失败（partial）→ 保持 reserved，expires_at 改为受理日 24:00（Asia/Shanghai），可重试；
--   重试 quota_retry_start：复用原预留，不查配额、不会 429 QUOTA_EXCEEDED，换新 lease_token，phase=running、expires_at=least(now+15min, 受理日24:00)；
--   步骤 2 重试成功 → 只结算一次；受理日结束未成功 / 删卡 → released；过受理日该轮不可重试，只能用新一天配额整卡重新生成；
--   步骤 3 失败/重试 → 已 settled，不释放、不重扣。跨 0 点按受理日（quota_date）计。
--   围栏：所有终态迁移都带 where status='reserved' and lease_token=$t and expires_at>now()；过期由 5 分钟 cron 释放；
--   迟到结果（token 不符/已过期/已释放）丢弃：不写结果、不结算，应用层记 late_result_discarded，本轮作废。
-- kind 即配额键，只有 jobprep_daily / questions_daily 走预留（jd_analyze 已废弃并入 jobprep_daily）；export/upload 不预留。
-- 同卡同类任务互斥：(kind, job_card_id) where status='reserved' 部分唯一索引（替代任务级 config_snapshot）。
-- 409 TASK_IN_PROGRESS 只在已有 reserved 且 phase=running 时返回；phase=awaiting_retry 时「重新生成」走 quota_regenerate。
create table quota_reservation (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users(id) on delete cascade,
  job_card_id uuid references job_card(id) on delete set null,
  kind        text not null check (kind in ('jobprep_daily','questions_daily')),
  task_id     text not null,                -- 逻辑任务 id，重试沿用
  idem_key    text not null unique,         -- kind:job_card_id:task_id，重试沿用
  lease_token uuid not null default gen_random_uuid(),  -- 围栏令牌；每次（重）跑换新
  quota_date  date not null default (now() at time zone 'Asia/Shanghai')::date,
  status      text not null default 'reserved' check (status in ('reserved','settled','released')),
  phase       text not null default 'running' check (phase in ('running','awaiting_retry')),  -- running: expires=开始+15min；awaiting_retry: expires=受理日24:00
  step2_failed_at timestamptz,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null default now() + interval '15 minutes',
  settled_at  timestamptz,
  released_at timestamptz,
  release_reason text check (release_reason in ('step1_failed','expired','card_deleted','retry_exhausted','retry_expired','user_regenerate','failed'))
);
create index quota_reservation_user_day_idx on quota_reservation (user_id, quota_date, status);
create index quota_reservation_expire_idx on quota_reservation (expires_at) where status = 'reserved';
create unique index quota_reservation_active_uq on quota_reservation (kind, job_card_id) where status = 'reserved';
-- quota.warn80：预留时 (settled+reserved)/limit ≥ 80% 触发；释放不撤回；按 user+kind+quota_date 去重
create table quota_warn_log (
  user_id    uuid not null references auth.users(id) on delete cascade,
  kind       text not null,
  quota_date date not null,
  created_at timestamptz not null default now(),
  primary key (user_id, kind, quota_date)
);
create trigger job_card_updated_at before update on job_card for each row execute function set_updated_at();
alter table ai_task add constraint ai_task_job_card_fk foreign key (job_card_id) references job_card(id) on delete cascade;
alter table ai_task add constraint ai_task_job_card_chk check ((type like 'job\_%') = (job_card_id is not null));
-- 单卡失败步重试计数（每卡每天 ≤ system_config.job_step_retry_daily，默认 3）
create index ai_task_job_card_idx on ai_task (job_card_id, created_at desc) where job_card_id is not null;

-- ========== PPT ==========
create table ppt_template (
  id            text primary key,           -- 'candy_purple'（默认）/ 'ink_wash' / 'clear_blue'（PRD v2.0 F12）
  name          text not null,
  thumbnail_url text,
  config        jsonb not null default '{}', -- 母版配置：背景图 key、配色、字体、版式
  is_active     boolean not null default true,
  sort          int not null default 0
);

create table ppt_project (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null references auth.users(id) on delete cascade,
  conversation_id uuid not null references conversation(id) on delete cascade,
  step            ppt_step not null default 'scope',
  scope           jsonb,
  outline         jsonb check (outline is null or jsonb_array_length(outline) between 3 and 30),  -- B4：大纲 3–30 页（默认 12 由接口/AI 估算给出）
  template_id     text references ppt_template(id),
  status          job_status not null default 'draft',
  file_key        text,
  file_expires_at timestamptz,          -- 文件保留：生成时间 + 30 天，到期由 cron 删除 Storage 文件并置 file_key=null
  download_url_expires_at timestamptz,
  link_reissue_date  date,                  -- AC-G-13：重签计数日期（Asia/Shanghai）
  link_reissue_count int not null default 0 check (link_reissue_count between 0 and 10),  -- 每文件每天 ≤10 次  -- download_url_expires_at = 下载入口关闭时间（生成 + 7 天，且不晚于 file_expires_at）；每次点击现签 10 分钟签名 URL，不落库
  stale_flags     jsonb not null default '{}',
  error           text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index ppt_project_conv_idx on ppt_project (conversation_id);
create trigger ppt_project_upd before update on ppt_project for each row execute function set_updated_at();

-- ========== 导出（知识库 zip；（一期不做岗位卡导出；面试报告随二期） 为同步接口，不落表） ==========
create table export_job (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users(id) on delete cascade,
  scope       text not null check (scope in ('all','space')),
  space_id    uuid references space(id),
  status      job_status not null default 'queued',
  file_key    text,
  expires_at  timestamptz,
  error       text,
  created_at  timestamptz not null default now()
);
create index export_job_user_idx on export_job (user_id, created_at desc);

