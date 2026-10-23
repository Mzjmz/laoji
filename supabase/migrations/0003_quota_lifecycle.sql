-- 任务: BE-1｜作者: opcs-后端开发｜日期: 2026-10-23
-- 目的: 配额表与预留生命周期函数 reserve/settle/release/step2_failed/retry/regenerate/release_expired、删卡释放、resume_delete（schema v2.2 第 446–622 行原文）
-- 回滚: 前滚迁移 create or replace 旧版函数
-- ========== 限额 ==========
create table quota_config (
  id            bigserial primary key,
  key           text not null,
  default_value int  not null,
  user_id       uuid references auth.users(id) on delete cascade,  -- null=全局默认
  updated_at    timestamptz not null default now()
);
create unique index quota_config_uq on quota_config (key, coalesce(user_id, '00000000-0000-0000-0000-000000000000'::uuid));

create table quota_usage (
  user_id  uuid not null references auth.users(id) on delete cascade,
  date     date not null,        -- Asia/Shanghai 日期
  key      text not null,
  used     int  not null default 0,
  reserved int  not null default 0,
  primary key (user_id, date, key)
);

insert into quota_config (key, default_value) values
  ('qa_daily',50),('organize_daily',30),('jobprep_daily',10),('questions_daily',5),('ppt_daily',3),
  ('export_daily',5),('max_input_chars',20000),  -- D2：已删除 tokens_daily（不设单用户每日 token 上限）
  ('otp_email_daily',10),('otp_ip_hourly',20);
-- PRD v2.1 §2.2：jobprep_daily=岗位解析 10 次/天（拆解+真相局+策略+匹配合计 1 次）；questions_daily=押题 5 次/天；成功才计，失败 quota_settle(id,false) 释放（v2.1 改为 quota_reservation 预留）
-- 【二期】('interview_daily',3)

-- v2.2 预留：用户级事务锁；同 idem_key 返回原预留（幂等）；超限返回 null（429 QUOTA_EXCEEDED）；
-- 同卡同类已有 reserved → 唯一索引冲突（API 409 TASK_IN_PROGRESS）；预留与 quota_usage 同事务同函数更新
create or replace function quota_day_end(d date) returns timestamptz language sql immutable as
$$ select ((d + 1)::timestamp at time zone 'Asia/Shanghai') $$;

create or replace function quota_reserve(p_user uuid, p_kind text, p_job_card uuid, p_task text)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_limit int; v_today date := (now() at time zone 'Asia/Shanghai')::date; v_cnt int; v_id uuid;
        v_idem text := p_kind || ':' || coalesce(p_job_card::text,'-') || ':' || p_task;
begin
  if p_kind not in ('jobprep_daily','questions_daily') then raise exception 'kind % does not reserve', p_kind; end if;
  perform pg_advisory_xact_lock(hashtext('quota:' || p_user::text));
  select id into v_id from quota_reservation where idem_key = v_idem;
  if v_id is not null then return v_id; end if;
  select coalesce(
    (select default_value from quota_config where key=p_kind and user_id=p_user),
    (select default_value from quota_config where key=p_kind and user_id is null)) into v_limit;
  select count(*) into v_cnt from quota_reservation
   where user_id=p_user and quota_date=v_today and kind=p_kind and status in ('reserved','settled');
  if v_cnt >= v_limit then return null; end if;
  insert into quota_reservation(user_id, job_card_id, kind, task_id, idem_key, quota_date)
  values (p_user, p_job_card, p_kind, p_task, v_idem, v_today) returning id into v_id;
  insert into quota_usage(user_id,date,key,reserved) values (p_user,v_today,p_kind,1)
  on conflict (user_id,date,key) do update set reserved = quota_usage.reserved + 1;
  if (v_cnt + 1) * 10 >= v_limit * 8 then
    insert into quota_warn_log(user_id,kind,quota_date) values (p_user,p_kind,v_today) on conflict do nothing;
  end if;
  return v_id;
end $$;

-- 内部：终态迁移（围栏条件更新 + quota_usage 同步）；p_token 为 null 仅供 cron/删卡
create or replace function quota_finish(p_id uuid, p_token uuid, p_commit boolean, p_reason text default null)
returns boolean language plpgsql security definer set search_path = public as $$
declare r quota_reservation;
begin
  update quota_reservation
     set status = case when p_commit then 'settled' else 'released' end,
         settled_at  = case when p_commit then now() end,
         released_at = case when p_commit then null else now() end,
         release_reason = case when p_commit then null else coalesce(p_reason,'failed') end
   where id = p_id and status = 'reserved'
     and (p_token is null or (lease_token = p_token and expires_at > now()))
  returning * into r;
  if r.id is null then return false; end if;  -- 迟到/重复：调用方记 late_result_discarded
  update quota_usage set reserved = greatest(reserved - 1,0),
         used = used + case when p_commit then 1 else 0 end
   where user_id=r.user_id and date=r.quota_date and key=r.kind;
  return true;
end $$;

create or replace function quota_settle(p_id uuid, p_token uuid) returns boolean
language sql security definer set search_path = public as $$ select quota_finish(p_id, p_token, true) $$;
create or replace function quota_release(p_id uuid, p_token uuid, p_reason text) returns boolean
language sql security definer set search_path = public as $$ select quota_finish(p_id, p_token, false, p_reason) $$;

-- 步骤 2 失败：保持 reserved，到受理日 24:00 过期
create or replace function quota_step2_failed(p_id uuid, p_token uuid) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  update quota_reservation set phase = 'awaiting_retry', lease_token = gen_random_uuid(), step2_failed_at = now(), expires_at = quota_day_end(quota_date)
   where id=p_id and status='reserved' and lease_token=p_token and expires_at > now();
  return found;
end $$;

-- 失败步重试：复用预留，不查配额、不会 429 QUOTA_EXCEEDED；phase=running、新 lease_token、
-- expires_at=least(now+15min, 受理日24:00)。重试再失败 → quota_step2_failed 回到 awaiting_retry（expires=受理日24:00）。
-- 过受理日 → 释放预留（release_reason=retry_expired）并返回 null，API 409 RETRY_EXPIRED，不调模型。
create or replace function quota_retry_start(p_id uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare v uuid;
begin
  update quota_reservation
     set lease_token = gen_random_uuid(), phase = 'running',
         expires_at = least(now() + interval '15 minutes', quota_day_end(quota_date))
   where id=p_id and status='reserved' and phase = 'awaiting_retry' and now() < quota_day_end(quota_date)
  returning lease_token into v;
  if v is null then
    perform quota_finish(id, null, false, 'retry_expired') from quota_reservation
     where id=p_id and status='reserved' and phase='awaiting_retry' and now() >= quota_day_end(quota_date);
  end if;
  return v;
end $$;

-- v2.2 重新生成（partial 待重试时用户确认「重新生成」）：一个事务内释放旧预留（user_regenerate）并预留新一轮（新 task_id）；
-- 新预留失败（超限）则整体回滚，旧预留保持 reserved/awaiting_retry，返回 null → API 429 QUOTA_EXCEEDED。
-- 旧预留不是 awaiting_retry（running → 409 TASK_IN_PROGRESS；已终态 → 走普通受理）返回 null 并抛出 'not_awaiting_retry'。
create or replace function quota_regenerate(p_old uuid, p_task text) returns uuid
language plpgsql security definer set search_path = public as $$
declare r quota_reservation; v uuid;
begin
  select * into r from quota_reservation where id=p_old for update;
  if r.id is null or r.status <> 'reserved' or r.phase <> 'awaiting_retry' then
    raise exception 'not_awaiting_retry' using errcode = 'P0001';
  end if;
  begin
    perform quota_finish(p_old, null, false, 'user_regenerate');
    v := quota_reserve(r.user_id, r.kind, r.job_card_id, p_task);
    if v is null then raise exception 'quota_exceeded' using errcode = 'P0002'; end if;
  exception when sqlstate 'P0002' then
    return null;  -- 子事务回滚：旧预留仍 reserved
  end;
  return v;
end $$;
revoke all on function quota_regenerate(uuid,text) from public, anon, authenticated;

-- cron 每 5 分钟：expires_at<=now 的 reserved 一律释放。running 的 expires=开始+15min；awaiting_retry 的 expires=受理日24:00，
-- 所以同一条件即可：partial 超过 15 分钟不会被释放，到受理日 24:00 才释放（release_reason=expired）
create or replace function quota_release_expired()
returns int language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_n int := 0;
begin
  for v_id in select id from quota_reservation where status='reserved' and expires_at <= now() for update skip locked loop
    if quota_finish(v_id, null, false, 'expired') then v_n := v_n + 1; end if;
  end loop;
  return v_n;
end $$;

-- 删卡（软删或硬删）释放该卡 reserved
create or replace function quota_release_card() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  for v_id in select id from quota_reservation where job_card_id = old.id and status='reserved' loop
    perform quota_finish(v_id, null, false, 'card_deleted');
  end loop;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
create trigger job_card_release_quota_del before delete on job_card for each row execute function quota_release_card();
create trigger job_card_release_quota_soft after update of deleted_at on job_card
  for each row when (old.deleted_at is null and new.deleted_at is not null) execute function quota_release_card();

-- v2.2 删除契约（P0-1）：删卡只删本卡 resume_snapshot（随卡）；删简历清空 resume_text_redacted、删原文件、
-- 记 file_deleted_at、已建卡 resume_file_id 置 null、快照保留；注销账号由 auth.users on delete cascade 全删
create or replace function resume_delete(p_user uuid, p_file uuid) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  update upload_file set resume_text_redacted = null, extracted_text = null, resume_deleted_at = now(), file_deleted_at = coalesce(file_deleted_at, now())
   where id=p_file and user_id=p_user and purpose='resume' and resume_deleted_at is null;
  if not found then return false; end if;
  update job_card set resume_file_id = null where resume_file_id = p_file;  -- resume_snapshot 不动
  return true;  -- Storage 原文件由 API 同步删除（失败走 delete_attempts 重试）
end $$;
revoke all on function quota_reserve(uuid,text,uuid,text) from public, anon, authenticated;
revoke all on function quota_finish(uuid,uuid,boolean,text) from public, anon, authenticated;
revoke all on function quota_settle(uuid,uuid) from public, anon, authenticated;
revoke all on function quota_release(uuid,uuid,text) from public, anon, authenticated;
revoke all on function quota_step2_failed(uuid,uuid) from public, anon, authenticated;
revoke all on function quota_retry_start(uuid) from public, anon, authenticated;
revoke all on function quota_release_expired() from public, anon, authenticated;
revoke all on function resume_delete(uuid,uuid) from public, anon, authenticated;

