-- 任务: MIG-0015 回滚｜日期: 2026-10-28
-- 把 quota_reserve / quota_settle 建回 0015 之前、0014 之后的生效定义。
-- quota_settle 是 0003 原文（只调 quota_finish，不写 quota_warn_log）。
-- quota_reserve 是 0013 原文：0003 第 55 行的预留时插入还在，阈值与出参是 0008，kind 含 export_daily。
-- 不把 quota_reserve 改回 0003 的 returns uuid。那会拆掉 0008 的 (id, warn80)，并让 0008 的 quota_regenerate 读不到 q.id。
-- 两边都是 CREATE OR REPLACE，同一签名，可与 0015 来回执行。

create or replace function quota_reserve(
  p_user uuid, p_kind text, p_job_card uuid, p_task text, out id uuid, out warn80 boolean)
language plpgsql security definer set search_path = public as $$
declare v_limit int; v_today date := (now() at time zone 'Asia/Shanghai')::date; v_cnt int; v_n int;
        v_idem text := p_kind || ':' || coalesce(p_job_card::text,'-') || ':' || p_task;
begin
  warn80 := false;
  if p_kind not in ('jobprep_daily','questions_daily','export_daily') then
    raise exception 'kind % does not reserve', p_kind;
  end if;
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
  if v_limit is not null and v_n >= greatest(1, floor(v_limit * 0.8)::int) then
    insert into quota_warn_log(user_id,kind,quota_date) values (p_user,p_kind,v_today) on conflict do nothing;
    warn80 := found;
  end if;
end $$;

create or replace function quota_settle(p_id uuid, p_token uuid) returns boolean
language sql security definer set search_path = public as $$ select quota_finish(p_id, p_token, true) $$;

revoke all on function quota_reserve(uuid, text, uuid, text) from public, anon, authenticated;
grant execute on function quota_reserve(uuid, text, uuid, text) to service_role;
revoke all on function quota_settle(uuid, uuid) from public, anon, authenticated;
grant execute on function quota_settle(uuid, uuid) to service_role;
