-- 任务: BE-3/BE-14｜作者: opcs-后端开发｜日期: 2026-10-23
-- 目的: 技术方案 v2.2.2 §6.1 —— ① llm_call_log 加 job_card_id、attempt；② system_config 补种 model_routes、llm_max_retries、各场景超时、entries_max=null；
--       ③ 测试钩子 12 覆盖表 test_config_override（仅 service_role）；④ comment on 修正 0001 中 file_deleted_at/resume_deleted_at 注释；
--       ⑤ quota_reserve 前滚：阈值 = greatest(1, floor(limit*0.8))，返回 warn80（每人每类每上海自然日仅首次 true）；
--       ⑥ 公共限流 rate_limit_counter + rate_limit_hit(key,limit,window_sec)，RLS 仅 service_role；
--       ⑦ entry_within_cap：entries_max 为 jsonb null 时不设硬顶（第 10001 条可写）。
-- 回滚（前滚脚本）: drop function rate_limit_hit(text,int,int); drop function entry_within_cap(uuid);
--       drop table rate_limit_counter, test_config_override;
--       alter table llm_call_log drop column job_card_id, drop column attempt;
--       delete from system_config where key in ('model_routes','llm_max_retries','llm_timeout_ms','job_cards_max','entries_max');
--       drop function quota_reserve(uuid,text,uuid,text) 后按 0003 原文重建 quota_reserve 与 quota_regenerate。
-- 只追加，不改 0001–0007。

-- ① llm_call_log
alter table llm_call_log add column if not exists job_card_id uuid references job_card(id) on delete set null;
alter table llm_call_log add column if not exists attempt smallint not null default 1;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'llm_call_log_attempt_chk') then
    alter table llm_call_log add constraint llm_call_log_attempt_chk check (attempt >= 1);
  end if;
end $$;
create index if not exists llm_call_log_job_card_idx on llm_call_log (job_card_id) where job_card_id is not null;
comment on column llm_call_log.job_card_id is '岗位卡 id（job_* 场景），可空';
comment on column llm_call_log.attempt is '本次请求内第几次调用，从 1 开始（含 4.7→4.3 降级）';

-- ② system_config 种子（与 web/src/server/llm/config.ts DEFAULT_ROUTES 一致）
insert into system_config (key, value) values
  ('model_routes', '{
    "qa":{"model":"grok-4.3","max_tokens":2000,"timeout_ms":60000},
    "chat":{"model":"grok-4.3","max_tokens":2000,"timeout_ms":60000},
    "reading":{"model":"grok-4.3","max_tokens":3000,"timeout_ms":60000},
    "title":{"model":"grok-4.3","max_tokens":64,"timeout_ms":15000},
    "organize":{"model":"grok-4.3","max_tokens":6000,"timeout_ms":60000},
    "job_analyze":{"model":"grok-4.7","max_tokens":4000,"timeout_ms":60000,"fallback":"grok-4.3"},
    "job_match":{"model":"grok-4.3","max_tokens":3000,"timeout_ms":60000},
    "job_plan":{"model":"grok-4.3","max_tokens":4000,"timeout_ms":60000},
    "job_questions":{"model":"grok-4.7","max_tokens":6000,"timeout_ms":60000,"fallback":"grok-4.3"},
    "ppt_outline":{"model":"grok-4.7","max_tokens":4000,"timeout_ms":60000,"fallback":"grok-4.3"},
    "ppt_content":{"model":"grok-4.7","max_tokens":8000,"timeout_ms":80000,"fallback":"grok-4.3"}}'),
  ('llm_max_retries', '2'),   -- 首次之外最多再调 2 次（含降级）
  ('llm_timeout_ms', '{"qa":60000,"chat":60000,"reading":60000,"title":15000,"organize":60000,"job_analyze":60000,"job_match":60000,"job_plan":60000,"job_questions":60000,"ppt_outline":60000,"ppt_content":80000}'),  -- 按场景超时，覆盖 model_routes.timeout_ms
  ('job_cards_max', '50'),    -- PRD v2.7：每用户岗位卡上限
  ('entries_max', 'null')     -- jsonb null：不设硬顶（上限待老板定）；第 10001 条可写
on conflict (key) do nothing;

-- entries_max 为 jsonb null（或未配置）时恒为 true。为数字时：未删除条数 < 上限才允许再写。
-- 不挂触发器：批量导入不因逐行 count 变成 O(n²)。应用在插入 entry 前调用。
create or replace function entry_within_cap(p_user uuid)
returns boolean language plpgsql stable security definer set search_path = public as $$
declare v jsonb; cap int; n int;
begin
  select value into v from system_config where key = 'entries_max';
  if v is null or v = 'null'::jsonb or jsonb_typeof(v) <> 'number' then return true; end if;
  cap := floor((v #>> '{}')::numeric)::int;
  select count(*) into n from entry where user_id = p_user and deleted_at is null;
  return n < cap;
end $$;
revoke all on function entry_within_cap(uuid) from public, anon, authenticated;

-- ③ 测试钩子 12 覆盖（scope_user_id 为空=全局测试覆盖；用户级默认 24h 过期）。仅 service_role。
create table if not exists test_config_override (
  id            bigserial primary key,
  key           text not null,
  value         jsonb not null,
  scope_user_id uuid references auth.users(id) on delete cascade,
  expires_at    timestamptz,
  updated_at    timestamptz not null default now(),
  check (scope_user_id is null or expires_at is not null)
);
create unique index if not exists test_config_override_uq
  on test_config_override (key, coalesce(scope_user_id, '00000000-0000-0000-0000-000000000000'::uuid));
alter table test_config_override enable row level security;  -- 不建策略：仅 service_role
revoke all on test_config_override from anon, authenticated;

-- ④ 修正 0001 注释：0001 第 124 行把 file_deleted_at 的说明错接在 resume_deleted_at 行尾，file_deleted_at 无注释
comment on column upload_file.file_deleted_at is '原文件（Storage 对象）删除时间；脱敏 ok/failed 后立即删，解析失败 ≤24h；用户删简历时也置位';
comment on column upload_file.resume_deleted_at is 'v2.2：用户删除简历时间（resume_text_redacted 已清空，行保留作审计；新建卡下拉不显示）';

-- ⑤ quota_reserve：80% 提醒口径（架构师裁定）：第 n 次使用 n >= greatest(1, floor(limit*0.8)) 触发；
--    每人每类每上海自然日只首次返回 warn80=true（quota_warn_log 去重）。返回类型变更须 drop 重建，并重建调用方 quota_regenerate。
drop function if exists quota_reserve(uuid,text,uuid,text);
create function quota_reserve(p_user uuid, p_kind text, p_job_card uuid, p_task text, out id uuid, out warn80 boolean)
language plpgsql security definer set search_path = public as $$
declare v_limit int; v_today date := (now() at time zone 'Asia/Shanghai')::date; v_cnt int; v_n int;
        v_idem text := p_kind || ':' || coalesce(p_job_card::text,'-') || ':' || p_task;
begin
  warn80 := false;
  if p_kind not in ('jobprep_daily','questions_daily') then raise exception 'kind % does not reserve', p_kind; end if;
  perform pg_advisory_xact_lock(hashtext('quota:' || p_user::text));
  select r.id into id from quota_reservation r where r.idem_key = v_idem;
  if id is not null then return; end if;  -- 幂等重放：warn80=false（已提示过）
  select coalesce(
    (select default_value from quota_config where key=p_kind and user_id=p_user),
    (select default_value from quota_config where key=p_kind and user_id is null)) into v_limit;
  select count(*) into v_cnt from quota_reservation r
   where r.user_id=p_user and r.quota_date=v_today and r.kind=p_kind and r.status in ('reserved','settled');
  if v_cnt >= v_limit then id := null; return; end if;
  insert into quota_reservation(user_id, job_card_id, kind, task_id, idem_key, quota_date)
  values (p_user, p_job_card, p_kind, p_task, v_idem, v_today) returning quota_reservation.id into id;
  insert into quota_usage(user_id,date,key,reserved) values (p_user,v_today,p_kind,1)
  on conflict (user_id,date,key) do update set reserved = quota_usage.reserved + 1;
  v_n := v_cnt + 1;
  -- greatest(1, …)：limit=1 时 floor(0.8)=0，仍应在第 1 次提醒。v_limit 为空则不提醒（与 0003 相同）。
  if v_limit is not null and v_n >= greatest(1, floor(v_limit * 0.8)::int) then
    insert into quota_warn_log(user_id,kind,quota_date) values (p_user,p_kind,v_today) on conflict do nothing;
    warn80 := found;
  end if;
end $$;
revoke all on function quota_reserve(uuid,text,uuid,text) from public, anon, authenticated;

create or replace function quota_regenerate(p_old uuid, p_task text) returns uuid
language plpgsql security definer set search_path = public as $$
declare r quota_reservation; v uuid;
begin
  select * into r from quota_reservation where quota_reservation.id=p_old for update;
  if r.id is null or r.status <> 'reserved' or r.phase <> 'awaiting_retry' then
    raise exception 'not_awaiting_retry' using errcode = 'P0001';
  end if;
  begin
    perform quota_finish(p_old, null, false, 'user_regenerate');
    select q.id into v from quota_reserve(r.user_id, r.kind, r.job_card_id, p_task) q;
    if v is null then raise exception 'quota_exceeded' using errcode = 'P0002'; end if;
  exception when sqlstate 'P0002' then
    return null;
  end;
  return v;
end $$;
revoke all on function quota_regenerate(uuid,text) from public, anon, authenticated;

-- ⑥ 公共限流：固定窗口计数（多实例共享）。过期行由日清理 delete where window_start < now() - interval '1 day'。
create table if not exists rate_limit_counter (
  key          text not null,
  window_start timestamptz not null,
  count        int not null default 0,
  primary key (key, window_start)
);
create index if not exists rate_limit_counter_ws_idx on rate_limit_counter (window_start);
alter table rate_limit_counter enable row level security;  -- 不建策略：仅 service_role
revoke all on rate_limit_counter from anon, authenticated;

create or replace function rate_limit_hit(p_key text, p_limit int, p_window_sec int, out ok boolean, out retry_after int)
language plpgsql security definer set search_path = public as $$
declare v_now timestamptz := clock_timestamp(); v_epoch bigint; v_ws timestamptz; v_cnt int;
begin
  if p_limit < 1 or p_window_sec < 1 then raise exception 'invalid rate limit args'; end if;
  v_epoch := floor(extract(epoch from v_now))::bigint;
  v_ws := to_timestamp(v_epoch - (v_epoch % p_window_sec));
  insert into rate_limit_counter as c (key, window_start, count) values (p_key, v_ws, 1)
  on conflict (key, window_start) do update set count = c.count + 1
  returning count into v_cnt;
  ok := v_cnt <= p_limit;
  retry_after := case when ok then 0 else greatest(1, ceil(extract(epoch from (v_ws + make_interval(secs => p_window_sec) - v_now)))::int) end;
end $$;
revoke all on function rate_limit_hit(text,int,int) from public, anon, authenticated;
