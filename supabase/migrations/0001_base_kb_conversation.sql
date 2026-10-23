-- 任务: BE-1｜作者: opcs-后端开发｜日期: 2026-10-23
-- 目的: 扩展、枚举、profile/OTP、空间/分类/条目/上传/向量、AI 任务、会话消息（schema v2.2 第 1–245 行原文）
-- 回滚: 新库无需回滚；如需撤销用 drop schema public cascade 后重放（仅限非 prod）
-- 「老己」一期数据库结构（Supabase / Postgres 15+）  v2.2 2026-10-23（对齐 PRD v2.7：预留生命周期/步骤2失败保留到受理日24:00/lease_token 围栏/迟到结果丢弃、kind=配额键、同卡同类互斥唯一索引、quota_warn_log、resume_delete 删除契约、删卡释放预留）；v2.1 2026-10-23（对齐 PRD v2.6：quota_reservation 预留/结算、upload_file.parse_fail_reason/redact_fail_reason、解析失败⇒redact_status 为 null、job_card.resume_snapshot/j14_free_regen_used/config_snapshot、partial 含 skipped、daily_budget_usd=15、告警表统一 cost_alert_log）；v2.0 2026-10-23（对齐 PRD v2.5：file_deleted_at/delete_attempts、job_step_retry_user_daily、step_status 加 skipped、P1 开关、checklist item id）；v1.8 2026-10-22（对齐 PRD v2.3.1：脱敏只去个人信息，经历正文原样保留，结构无变化）；v1.7（对齐 PRD v2.3：熔断可配置默认关、删除跨境同意、简历脱敏 resume_text_redacted、配额 10/5、成本看板与告警移附录 G-2）；v1.6（对齐 PRD v2.2：job_card 步骤状态机/plan_json/confidence/quote、跨境同意、resume_upload_enabled、花费看板视图、一期只用 xAI embedding）；v1.5（面试前准备 job_card；模拟面试移二期）  v1.0 2026-10-21  opcs-架构师
-- 约定：主键 uuid；时间 timestamptz；软删除 deleted_at；所有业务表 user_id 关联 auth.users 并开启 RLS。
-- 服务端（Next.js API）使用用户 JWT 访问 → 受 RLS 约束；后台任务使用 service_role（绕过 RLS），仅限服务端。

create extension if not exists vector;
create extension if not exists pg_trgm;
create extension if not exists pgcrypto;
-- pg_cron（TR-OPS-01）：见 db/migrations/ops_pg_cron.sql，quota_release_expired 每 5 分钟库内执行

-- ========== 枚举 ==========
create type space_type        as enum ('role','reading','custom');
create type role_key          as enum ('bigdata','data_dev','dw');
create type difficulty_level  as enum ('junior','mid','senior');
create type entry_source      as enum ('manual','paste','file','ai','reading','interview');  -- 'interview' 值为二期模拟面试保留（enum 值无法便宜删除，一期不写入）
create type entry_status      as enum ('draft','organizing','pending_confirm','active');
create type embed_status      as enum ('pending','done','failed');
create type task_status       as enum ('queued','running','succeeded','failed');
create type conv_type         as enum ('chat','qa','reading');
create type msg_role          as enum ('user','assistant','system');
create type msg_status        as enum ('ok','interrupted','failed');
-- 【二期】create type interview_status  as enum ('configuring','in_progress','completed','aborted','cancelled');
create type ppt_step          as enum ('scope','outline','template','generate');
create type job_status        as enum ('draft','queued','generating','succeeded','failed');

-- ========== 通用：updated_at 触发器 ==========
create or replace function set_updated_at() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;

-- ========== 用户资料（auth.users 由 Supabase Auth 管理） ==========
create table profile (
  id                    uuid primary key references auth.users(id) on delete cascade,
  email                 text not null unique check (char_length(email) <= 100),
  nickname              text check (char_length(nickname) between 1 and 20),
  avatar_url            text,
  wechat_openid         text unique,          -- 预留，一期不写入
  wechat_unionid        text unique,          -- 预留，一期不写入
  target_roles          role_key[] not null default '{}',
  onboarded             boolean not null default false,
  status                text not null default 'active' check (status in ('active','disabled')),
  agreed_terms_version  text not null,
  agreed_at             timestamptz not null,
  created_at            timestamptz not null default now(),
  last_login_at         timestamptz
);

-- 验证码发送频控日志（验证码本身由 Supabase Auth OTP 管理，这里只做 PRD 的自定义频控与审计）
create table otp_send_log (
  id          bigserial primary key,
  email       text not null,
  ip          inet,
  success     boolean not null,
  created_at  timestamptz not null default now()
);

-- B2：验证码校验失败计数（Supabase verifyOtp 不支持按次作废，由 /auth/verify 服务端代理实现）
-- 每次成功发送验证码新建一行（code_issued_at = 发送时间）；校验失败 fail_count+1，达到 5 次写 invalidated_at，
-- 之后该验证码一律拒绝，必须重新获取。仅 service_role 访问。
create table otp_verify_attempt (
  id             bigserial primary key,
  email          text not null,
  code_issued_at timestamptz not null,
  fail_count     int not null default 0 check (fail_count between 0 and 5),
  invalidated_at timestamptz,
  verified_at    timestamptz,
  updated_at     timestamptz not null default now(),
  unique (email, code_issued_at)
);
create index otp_verify_attempt_email_idx on otp_verify_attempt (email, code_issued_at desc);
create index otp_send_log_email_idx on otp_send_log (email, created_at desc);
create index otp_send_log_ip_idx    on otp_send_log (ip, created_at desc);

-- ========== 空间 / 分类 / 条目 ==========
create table space (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users(id) on delete cascade,
  name        text not null check (char_length(name) between 1 and 20),
  type        space_type not null,
  role_key    role_key,
  description text check (char_length(description) <= 100),
  icon        text,
  sort        int not null default 0,
  is_system   boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  deleted_at  timestamptz
);
create unique index space_user_name_uq on space (user_id, name) where deleted_at is null;
create index space_user_idx on space (user_id, sort) where deleted_at is null;
create trigger space_upd before update on space for each row execute function set_updated_at();

create table category (
  id          uuid primary key default gen_random_uuid(),
  space_id    uuid not null references space(id) on delete cascade,
  user_id     uuid not null references auth.users(id) on delete cascade,
  parent_id   uuid references category(id),  -- 预留多级
  name        text not null check (char_length(name) between 1 and 20),
  sort        int not null default 0,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  deleted_at  timestamptz
);
create unique index category_space_name_uq on category (space_id, name) where deleted_at is null;
create index category_space_idx on category (space_id, sort) where deleted_at is null;
create trigger category_upd before update on category for each row execute function set_updated_at();

create table upload_file (
  id                 uuid primary key default gen_random_uuid(),
  user_id            uuid not null references auth.users(id) on delete cascade,
  purpose            text not null default 'entry' check (purpose in ('entry','reading','resume','jd')),  -- PRD v2.1 附录 C
  filename           text not null,
  mime               text not null check (mime in ('text/markdown','text/plain','application/pdf')),
  size               int  not null check (size <= 10485760),
  storage_key        text not null,
  parse_status       text not null default 'pending' check (parse_status in ('pending','done','failed','scanned_pdf')),
  extracted_text     text,                  -- 原文抽取文本（新加坡 Supabase）；purpose=resume 时脱敏成功后置空，只保留脱敏文本
  extracted_text_len int,
  -- PRD v2.3 §3 F09 简历脱敏（服务端，调用模型前必做）；所有模型调用与 N() 校验只用脱敏文本
  resume_text_redacted text,               -- 仅 purpose=resume
  redact_status      text check (redact_status in ('pending','ok','failed')),  -- failed=兜底正则仍命中（RESUME_REDACT_FAILED）；pending>30s 视为 failed
  file_deleted_at    timestamptz,
  resume_deleted_at  timestamptz,           -- v2.2：用户删除简历时间（resume_text_redacted 已清空，行保留作审计；新建卡下拉不显示）           -- 原文件删除时间；脱敏 ok/failed 后立即删，解析失败 ≤24h
  delete_attempts    int not null default 0,  -- 删除重试次数，3 次失败告警
  redacted_count     int not null default 0, -- 替换命中数（不记内容）
  -- v2.1（PRD v2.6 P0-2）解析与脱敏分开：解析失败/超时(>60s)/扫描件 ⇒ redact_status 保持 null（脱敏未开始），记 parse_fail_reason
  parse_fail_reason  text check (parse_fail_reason in ('timeout','unsupported','scanned','corrupt')),
  -- 脱敏超时(>30s)/命中强规则/模型错误 ⇒ redact_status='failed'（走 J14），记 redact_fail_reason
  redact_fail_reason text check (redact_fail_reason in ('timeout','strong_rule_hit','model_error')),
  constraint upload_file_parse_redact_chk check (
        (parse_status not in ('failed','scanned_pdf') or redact_status is null)
    and (parse_fail_reason is null or parse_status in ('failed','scanned_pdf'))
    and (redact_fail_reason is null or redact_status = 'failed')),
  constraint upload_file_redact_chk check (
       (purpose <> 'resume' and resume_text_redacted is null and redact_status is null)
    or (purpose = 'resume' and (redact_status is distinct from 'ok' or resume_deleted_at is not null or (resume_text_redacted is not null and extracted_text is null)))),
  created_at         timestamptz not null default now()
);
create index upload_file_user_idx on upload_file (user_id, created_at desc);

create table entry (
  id               uuid primary key default gen_random_uuid(),
  user_id          uuid not null references auth.users(id) on delete cascade,
  space_id         uuid not null references space(id),
  category_id      uuid not null references category(id),
  title            text not null check (char_length(title) between 1 and 100),
  question         text check (char_length(question) <= 500),
  key_points       jsonb not null default '[]' check (jsonb_typeof(key_points)='array' and jsonb_array_length(key_points) <= 10),
  content_md       text check (char_length(content_md) <= 20000),
  tags             text[] not null default '{}' check (cardinality(tags) <= 10),
  difficulty       difficulty_level,
  source_type      entry_source not null default 'manual',
  source_ref_id    uuid,
  status           entry_status not null default 'draft',
  embedding_status embed_status not null default 'pending',
  embedding_retry  int not null default 0,
  version          int not null default 1,
  search_text      text generated always as (
                     coalesce(title,'') || ' ' || coalesce(question,'') || ' ' ||
                     coalesce(content_md,'')) stored,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  deleted_at       timestamptz
);
create index entry_user_space_idx on entry (user_id, space_id, category_id, updated_at desc) where deleted_at is null;
create index entry_tags_idx       on entry using gin (tags);
create index entry_trgm_idx       on entry using gin (search_text gin_trgm_ops);  -- 中文关键词检索（pg_trgm）
create index entry_embed_pending  on entry (embedding_status) where embedding_status <> 'done' and deleted_at is null;
create trigger entry_upd before update on entry for each row execute function set_updated_at();

-- 向量表：embedding 不固定维度，按 model 建部分 HNSW 索引，方便主备模型切换（见技术方案 §5）
create table entry_embedding (
  entry_id    uuid not null references entry(id) on delete cascade,
  chunk_index int  not null,
  user_id     uuid not null references auth.users(id) on delete cascade,
  space_id    uuid not null,
  chunk_text  text not null,
  model       text not null,      -- 如 'xai:v1@1024' / 'bge-small-zh-v1.5@512'
  embedding   vector not null,
  created_at  timestamptz not null default now(),
  primary key (entry_id, chunk_index, model)
);
create index entry_embedding_user_idx on entry_embedding (user_id, space_id);
-- 主选：xAI embedding，统一请求 dimensions=1024
create index entry_embedding_xai_hnsw on entry_embedding
  using hnsw ((embedding::vector(1024)) vector_cosine_ops) where model = 'xai:v1@1024';
-- 二期备选：bge-small-zh-v1.5（512 维）
-- 【二期备选】一期只用 xAI embedding（PRD v2.2 关闭表 A1），bge 索引二期启用时去注释
-- create index entry_embedding_bge_hnsw on entry_embedding
--   using hnsw ((embedding::vector(512)) vector_cosine_ops) where model = 'bge-small-zh-v1.5@512';

-- ========== AI 任务 ==========
create table ai_task (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users(id) on delete cascade,
  type        text not null check (type in ('organize','split','reading_to_entry','job_analyze','job_match','job_plan','job_questions')),
  job_card_id uuid,  -- job_* 任务关联岗位卡（其它类型为空）；外键在 job_card 建表后补
  input_ref   jsonb not null,
  output      jsonb,
  status      task_status not null default 'queued',
  error       text,
  tokens_in   int not null default 0,
  tokens_out  int not null default 0,
  model       text,
  created_at  timestamptz not null default now(),
  finished_at timestamptz
);
create index ai_task_user_idx on ai_task (user_id, created_at desc);
-- 面试准备频控：每用户每分钟最多 2 次 job_* 生成（PRD §2.3 / AC-09-11），服务端 count 此索引
create index ai_task_job_rate_idx on ai_task (user_id, created_at desc) where type like 'job\_%';

-- ========== 会话 / 消息 ==========
create table conversation (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users(id) on delete cascade,
  type        conv_type not null,
  title       text,
  space_scope jsonb not null default '{}',
  use_kb      boolean not null default false,
  book_title  text check (char_length(book_title) <= 50),
  book_author text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  deleted_at  timestamptz
);
create index conversation_user_idx on conversation (user_id, type, updated_at desc) where deleted_at is null;
create index conversation_title_trgm on conversation using gin (title gin_trgm_ops);
create trigger conversation_upd before update on conversation for each row execute function set_updated_at();

create table message (
  id              uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references conversation(id) on delete cascade,
  user_id         uuid not null references auth.users(id) on delete cascade,
  role            msg_role not null,
  content         text not null,
  citations       jsonb not null default '[]',
  card_type       text check (card_type in ('scope_confirm','outline')),
  card_payload    jsonb,
  feedback        text check (feedback in ('up','down')),
  model           text,
  tokens_in       int not null default 0,
  tokens_out      int not null default 0,
  status          msg_status not null default 'ok',
  created_at      timestamptz not null default now()
);
create index message_conv_idx on message (conversation_id, created_at);
create index message_content_trgm on message using gin (content gin_trgm_ops);
