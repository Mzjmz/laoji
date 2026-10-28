-- 任务: MIG-0015｜日期: 2026-10-28
-- 目的: quota.warn80 只在成功结算、且已结算 used 达到 max(1, floor(0.8*limit)) 时写入 quota_warn_log。
--       预留不写。释放不写、也不删已有行。同一 user+kind+上海 quota_date 只一行。limit<=0 不写。
--       0003 第 55 行的插入经 0008、0013 仍在 quota_reserve。本文件用 CREATE OR REPLACE 挪到 quota_settle。
--       不改 0003：已合并迁移不可改。签名不变（reserve 仍是 0013 的 id+warn80，settle 仍返回 boolean）。
-- 回滚: supabase/migrations/down/0015_warn80_on_settle.down.sql
--       quota_settle 按 0003 原文建回。quota_reserve 按 0014 上生效的 0013 原文建回
--       （含 export_daily 与 warn80 出参；若改回 0003 的 returns uuid，0013 的 quota_regenerate 会断）。
-- 批准: 2026-10-28 15:57 UTC+8。只替换这两个函数，不改表。

create or replace function quota_reserve(
  p_user uuid, p_kind text, p_job_card uuid, p_task text, out id uuid, out warn80 boolean)
language plpgsql security definer set search_path = public as $$
declare v_limit int; v_today date := (now() at time zone 'Asia/Shanghai')::date; v_cnt int;
        v_idem text := p_kind || ':' || coalesce(p_job_card::text,'-') || ':' || p_task;
begin
  warn80 := false;
  if p_kind not in ('jobprep_daily','questions_daily','export_daily') then
    raise exception 'kind % does not reserve', p_kind;
  end if;
  perform pg_advisory_xact_lock(hashtext('quota:' || p_user::text));
  select r.id into id from quota_reservation r where r.idem_key = v_idem;
  if id is not null then return; end if;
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
end $$;

-- 成功结算后看 quota_usage.used（不含 reserved）。释放仍走 quota_finish，不进这里。
create or replace function quota_settle(p_id uuid, p_token uuid) returns boolean
language plpgsql security definer set search_path = public as $$
declare ok boolean; r quota_reservation; v_limit int; v_used int; v_line int;
begin
  ok := quota_finish(p_id, p_token, true);
  if not ok then return false; end if;
  select * into r from quota_reservation where id = p_id;
  if r.id is null or r.status <> 'settled' then return true; end if;
  select coalesce(
    (select default_value from quota_config where key = r.kind and user_id = r.user_id),
    (select default_value from quota_config where key = r.kind and user_id is null)) into v_limit;
  if v_limit is null or v_limit <= 0 then return true; end if;
  select u.used into v_used from quota_usage u
   where u.user_id = r.user_id and u.date = r.quota_date and u.key = r.kind;
  v_line := greatest(1, floor(v_limit * 0.8)::int);
  if v_used is not null and v_used >= v_line then
    insert into quota_warn_log(user_id, kind, quota_date)
    values (r.user_id, r.kind, r.quota_date)
    on conflict do nothing;
  end if;
  return true;
end $$;

revoke all on function quota_reserve(uuid, text, uuid, text) from public, anon, authenticated;
grant execute on function quota_reserve(uuid, text, uuid, text) to service_role;
revoke all on function quota_settle(uuid, uuid) from public, anon, authenticated;
grant execute on function quota_settle(uuid, uuid) to service_role;
