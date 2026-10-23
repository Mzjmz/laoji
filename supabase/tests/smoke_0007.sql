-- 任务: BE-3｜作者: opcs-后端开发｜日期: 2026-10-23
-- 目的: 0007 冒烟。不依赖 pg_cron 调度，以 service_role 直接调 quota_release_expired()：
--       过期的 reserved 被释放（release_reason=expired，quota_usage.reserved 递减），未过期的保留；
--       另断言 0007 注册了且只注册了一个 quota_release_expired 定时任务（本机无 pg_cron 时为 cron 桩）。
-- 全程在事务内，结尾 rollback，不影响后续重跑轮。
begin;
insert into auth.users(id, email) values ('00000000-0000-0000-0000-00000000c007', 'smoke0007@example.com');
insert into quota_usage(user_id, date, key, used, reserved)
values ('00000000-0000-0000-0000-00000000c007', (now() at time zone 'Asia/Shanghai')::date, 'jobprep_daily', 0, 3);
insert into quota_reservation(id, user_id, kind, task_id, idem_key, status, phase, expires_at) values
  ('00000000-0000-0000-0007-000000000001', '00000000-0000-0000-0000-00000000c007', 'jobprep_daily', 't1', 's7:t1', 'reserved', 'running',        now() - interval '1 minute'),
  ('00000000-0000-0000-0007-000000000002', '00000000-0000-0000-0000-00000000c007', 'jobprep_daily', 't2', 's7:t2', 'reserved', 'awaiting_retry', now() - interval '1 second'),
  ('00000000-0000-0000-0007-000000000003', '00000000-0000-0000-0000-00000000c007', 'jobprep_daily', 't3', 's7:t3', 'reserved', 'running',        now() + interval '10 minutes'),
  ('00000000-0000-0000-0007-000000000004', '00000000-0000-0000-0000-00000000c007', 'jobprep_daily', 't4', 's7:t4', 'settled',  'running',        now() - interval '1 hour');

set local role service_role;
do $$
declare n int; r record;
begin
  n := quota_release_expired();
  if n <> 2 then raise exception 'smoke_0007: 应释放 2 条过期预留，实际 %', n; end if;

  select status, release_reason, released_at into r from quota_reservation where id = '00000000-0000-0000-0007-000000000001';
  if r.status <> 'released' or r.release_reason <> 'expired' or r.released_at is null then
    raise exception 'smoke_0007: 过期 running 预留未释放 (%/%)', r.status, r.release_reason; end if;
  select status, release_reason into r from quota_reservation where id = '00000000-0000-0000-0007-000000000002';
  if r.status <> 'released' or r.release_reason <> 'expired' then
    raise exception 'smoke_0007: 过期 awaiting_retry 预留未释放 (%/%)', r.status, r.release_reason; end if;
  select status into r from quota_reservation where id = '00000000-0000-0000-0007-000000000003';
  if r.status <> 'reserved' then raise exception 'smoke_0007: 未过期预留被误释放 (%)', r.status; end if;
  select status into r from quota_reservation where id = '00000000-0000-0000-0007-000000000004';
  if r.status <> 'settled' then raise exception 'smoke_0007: 已结算预留被改动 (%)', r.status; end if;

  select reserved, used into r from quota_usage where user_id = '00000000-0000-0000-0000-00000000c007';
  if r.reserved <> 1 or r.used <> 0 then
    raise exception 'smoke_0007: quota_usage 应为 reserved=1 used=0，实际 reserved=% used=%', r.reserved, r.used; end if;

  n := quota_release_expired();
  if n <> 0 then raise exception 'smoke_0007: 二次调用应释放 0 条，实际 %', n; end if;
end $$;
reset role;

do $$
declare n int;
begin
  select count(*) into n from cron.job where jobname = 'quota_release_expired';
  if n <> 1 then raise exception 'smoke_0007: cron.job 中 quota_release_expired 应恰好 1 条，实际 %', n; end if;
end $$;
rollback;
\echo smoke_0007 ok
