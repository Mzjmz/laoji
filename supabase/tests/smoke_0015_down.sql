-- MIG-0015 回滚后的旧行为：预留跨过线就写 quota_warn_log，结算不写。
-- limit=3 的第 2 次预留告警，用来确认建回的是 0013（floor 0.8），不是 0003 的 (n*10>=limit*8)（那条要第 3 次）。
\set ON_ERROR_STOP 1

insert into auth.users values ('15151515-1515-1515-1515-151515151515','mig0015@x.com') on conflict do nothing;
insert into profile(id,email,agreed_terms_version,agreed_at) values
 ('15151515-1515-1515-1515-151515151515','mig0015@x.com','v1',now()) on conflict do nothing;
insert into job_card(id,user_id,title,jd_text)
select ('15151515-0000-0000-0000-'||lpad(g::text,12,'0'))::uuid,
       '15151515-1515-1515-1515-151515151515','卡'||g, repeat('JD',30)
from generate_series(1,8) g
on conflict do nothing;

create or replace function pg_temp.logs(p_user uuid, p_kind text) returns int language sql as $$
  select count(*)::int from quota_warn_log where user_id=p_user and kind=p_kind $$;
create or replace function pg_temp.wipe(p_user uuid, p_kind text, p_limit int) returns void language plpgsql as $$
begin
  delete from quota_reservation where user_id=p_user and kind=p_kind;
  delete from quota_usage where user_id=p_user and key=p_kind;
  delete from quota_warn_log where user_id=p_user and kind=p_kind;
  delete from quota_config where user_id=p_user and key=p_kind;
  insert into quota_config(key,default_value,user_id) values (p_kind, p_limit, p_user);
end $$;
create or replace function pg_temp.res(p_user uuid, p_kind text, p_card uuid, p_task text,
  out id uuid, out warn80 boolean, out token uuid) language plpgsql as $$
#variable_conflict use_variable
begin
  select q.id, q.warn80 into id, warn80 from quota_reserve(p_user, p_kind, p_card, p_task) q;
  if id is not null then
    select r.lease_token into token from quota_reservation r where r.id = id;
  end if;
end $$;

do $$
declare
  u uuid := '15151515-1515-1515-1515-151515151515';
  r record; src text; i int;
begin
  src := pg_get_functiondef('quota_reserve(uuid,text,uuid,text)'::regprocedure);
  if src not like '%quota_warn_log%' then raise exception 'ASSERT 回滚后 reserve 应写日志'; end if;
  if src not like '%export_daily%' then raise exception 'ASSERT 回滚后 reserve 仍接受 export_daily'; end if;
  src := pg_get_functiondef('quota_settle(uuid,uuid)'::regprocedure);
  if src like '%quota_warn_log%' then raise exception 'ASSERT 回滚后 settle 不应写日志'; end if;
  if src not like '%quota_finish(p_id, p_token, true)%' then raise exception 'ASSERT settle 应回到 0003'; end if;

  perform pg_temp.wipe(u, 'jobprep_daily', 5);
  for i in 1..3 loop
    select * into r from pg_temp.res(u, 'jobprep_daily',
      ('15151515-0000-0000-0000-'||lpad(i::text,12,'0'))::uuid, 'old'||i);
    if r.id is null or r.warn80 or pg_temp.logs(u, 'jobprep_daily') <> 0 then
      raise exception 'ASSERT 旧口径第 % 次预留不应告警', i;
    end if;
  end loop;
  select * into r from pg_temp.res(u, 'jobprep_daily', '15151515-0000-0000-0000-000000000004', 'old4');
  if r.id is null or not r.warn80 or pg_temp.logs(u, 'jobprep_daily') <> 1 then
    raise exception 'ASSERT 旧口径第 4 次预留应写 1 行且 warn80';
  end if;
  select * into r from pg_temp.res(u, 'jobprep_daily', '15151515-0000-0000-0000-000000000005', 'old5');
  if r.warn80 or pg_temp.logs(u, 'jobprep_daily') <> 1 then
    raise exception 'ASSERT 旧口径同日第 5 次预留不重复';
  end if;
  delete from quota_warn_log where user_id=u and kind='jobprep_daily';
  select * into r from pg_temp.res(u, 'jobprep_daily', '15151515-0000-0000-0000-000000000004', 'old4');
  if not quota_settle(r.id, r.token) then raise exception 'ASSERT 旧口径结算应成功'; end if;
  if pg_temp.logs(u, 'jobprep_daily') <> 0 then raise exception 'ASSERT 旧口径结算不应补写日志'; end if;

  perform pg_temp.wipe(u, 'jobprep_daily', 3);
  select * into r from pg_temp.res(u, 'jobprep_daily', '15151515-0000-0000-0000-000000000001', 'l3a');
  if r.warn80 then raise exception 'ASSERT limit=3 第 1 次预留不应告警'; end if;
  select * into r from pg_temp.res(u, 'jobprep_daily', '15151515-0000-0000-0000-000000000002', 'l3b');
  if not r.warn80 or pg_temp.logs(u, 'jobprep_daily') <> 1 then
    raise exception 'ASSERT limit=3 第 2 次预留应告警（0013 口径）';
  end if;
  if not quota_release(r.id, r.token, 'failed') then raise exception 'ASSERT 释放失败'; end if;
  if pg_temp.logs(u, 'jobprep_daily') <> 1 then raise exception 'ASSERT 旧口径释放不撤回'; end if;

  perform pg_temp.wipe(u, 'export_daily', 5);
  select * into r from pg_temp.res(u, 'export_daily', null, 'ex-down');
  if r.id is null then raise exception 'ASSERT 回滚后 export_daily 仍可预留'; end if;
end $$;
\echo '0015 回滚断言全部通过'
