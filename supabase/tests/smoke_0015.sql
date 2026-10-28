-- MIG-0015 前滚行为。库上已是 0015。任一失败即 ERROR。
-- (b) 预留跨过 80% 不写 quota_warn_log，warn80=false。
-- (c) 结算跨过线写一行；同日再结算不重复。释放不写、不删。
-- limit<=0 不写。jobprep limit=3 与 ppt_daily=3 同一条线：第 2 次结算才写。
\set ON_ERROR_STOP 1

insert into auth.users values ('15151515-1515-1515-1515-151515151515','mig0015@x.com') on conflict do nothing;
insert into auth.users values ('15151515-1515-1515-1515-151515151516','mig0015b@x.com') on conflict do nothing;
insert into profile(id,email,agreed_terms_version,agreed_at) values
 ('15151515-1515-1515-1515-151515151515','mig0015@x.com','v1',now()),
 ('15151515-1515-1515-1515-151515151516','mig0015b@x.com','v1',now())
 on conflict do nothing;
insert into job_card(id,user_id,title,jd_text)
select ('15151515-0000-0000-0000-'||lpad(g::text,12,'0'))::uuid,
       '15151515-1515-1515-1515-151515151515','卡'||g, repeat('JD',30)
from generate_series(1,8) g
on conflict do nothing;
insert into job_card(id,user_id,title,jd_text) values
 ('15151515-0000-0000-0000-000000000099','15151515-1515-1515-1515-151515151516','乙',repeat('JD',30))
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
  b uuid := '15151515-1515-1515-1515-151515151516';
  r record; src text; n int; i int;
  card uuid;
begin
  src := pg_get_functiondef('quota_reserve(uuid,text,uuid,text)'::regprocedure);
  if src like '%quota_warn_log%' then raise exception 'ASSERT reserve 函数体不应写日志'; end if;
  src := pg_get_functiondef('quota_settle(uuid,uuid)'::regprocedure);
  if src not like '%quota_warn_log%' then raise exception 'ASSERT settle 函数体应写日志'; end if;
  if src not like '%v_limit <= 0%' then raise exception 'ASSERT settle 应拒绝 limit<=0'; end if;

  -- (b) limit 5，线是 4。预留 4 次：settled+reserved 到线，日志仍是 0。
  perform pg_temp.wipe(u, 'jobprep_daily', 5);
  for i in 1..4 loop
    card := ('15151515-0000-0000-0000-'||lpad(i::text,12,'0'))::uuid;
    select * into r from pg_temp.res(u, 'jobprep_daily', card, 'hold'||i);
    if r.id is null or r.warn80 then raise exception 'ASSERT 预留 % 不应告警 id=% warn=%', i, r.id, r.warn80; end if;
    if pg_temp.logs(u, 'jobprep_daily') <> 0 then raise exception 'ASSERT 预留 % 写了日志', i; end if;
  end loop;
  select * into r from pg_temp.res(u, 'jobprep_daily', '15151515-0000-0000-0000-000000000004', 'hold4');
  if r.warn80 or pg_temp.logs(u, 'jobprep_daily') <> 0 then raise exception 'ASSERT 幂等重放不应告警'; end if;
  for i in 1..4 loop
    select * into r from pg_temp.res(u, 'jobprep_daily',
      ('15151515-0000-0000-0000-'||lpad(i::text,12,'0'))::uuid, 'hold'||i);
    if not quota_release(r.id, r.token, 'failed') then raise exception 'ASSERT 释放 % 失败', i; end if;
  end loop;
  if pg_temp.logs(u, 'jobprep_daily') <> 0 then raise exception 'ASSERT 释放跨线预留不应写日志'; end if;

  -- (c) 第 4 次结算写一行；第 5 次不重复；中间的释放不删。
  perform pg_temp.wipe(u, 'jobprep_daily', 5);
  for i in 1..3 loop
    select * into r from pg_temp.res(u, 'jobprep_daily',
      ('15151515-0000-0000-0000-'||lpad(i::text,12,'0'))::uuid, 'set'||i);
    if not quota_settle(r.id, r.token) then raise exception 'ASSERT 结算 % 失败', i; end if;
  end loop;
  if pg_temp.logs(u, 'jobprep_daily') <> 0 then raise exception 'ASSERT used=3 未到线不应写'; end if;
  select * into r from pg_temp.res(u, 'jobprep_daily', '15151515-0000-0000-0000-000000000004', 'cross');
  if r.warn80 or pg_temp.logs(u, 'jobprep_daily') <> 0 then raise exception 'ASSERT 跨线预留仍不写'; end if;
  if not quota_settle(r.id, r.token) then raise exception 'ASSERT 跨线结算失败'; end if;
  if pg_temp.logs(u, 'jobprep_daily') <> 1 then raise exception 'ASSERT 跨线结算应写 1 行，得 %', pg_temp.logs(u, 'jobprep_daily'); end if;
  select * into r from pg_temp.res(u, 'jobprep_daily', '15151515-0000-0000-0000-000000000005', 'rel');
  if not quota_release(r.id, r.token, 'failed') then raise exception 'ASSERT 释放失败'; end if;
  if pg_temp.logs(u, 'jobprep_daily') <> 1 then raise exception 'ASSERT 释放不应撤回日志'; end if;
  select * into r from pg_temp.res(u, 'jobprep_daily', '15151515-0000-0000-0000-000000000005', 'again');
  if not quota_settle(r.id, r.token) then raise exception 'ASSERT 第二次跨线结算失败'; end if;
  if pg_temp.logs(u, 'jobprep_daily') <> 1 then raise exception 'ASSERT 同日应仍是 1 行，得 %', pg_temp.logs(u, 'jobprep_daily'); end if;

  -- 错 token 不写。limit=1 时正确结算才写。
  perform pg_temp.wipe(u, 'jobprep_daily', 1);
  select * into r from pg_temp.res(u, 'jobprep_daily', '15151515-0000-0000-0000-000000000001', 'bad');
  if quota_settle(r.id, gen_random_uuid()) then raise exception 'ASSERT 错 token 应失败'; end if;
  if pg_temp.logs(u, 'jobprep_daily') <> 0 then raise exception 'ASSERT 失败结算不应写'; end if;
  if not quota_settle(r.id, r.token) then raise exception 'ASSERT 正确结算应成功'; end if;
  if pg_temp.logs(u, 'jobprep_daily') <> 1 then raise exception 'ASSERT limit=1 第 1 次结算应写'; end if;

  -- limit=3：第 2 次结算写，第 3 次不重复。与 ppt_daily=3 同一条线。
  perform pg_temp.wipe(u, 'jobprep_daily', 3);
  for i in 1..3 loop
    select * into r from pg_temp.res(u, 'jobprep_daily',
      ('15151515-0000-0000-0000-'||lpad(i::text,12,'0'))::uuid, 'p'||i);
    if r.warn80 then raise exception 'ASSERT limit=3 预留 % 不应告警', i; end if;
    if not quota_settle(r.id, r.token) then raise exception 'ASSERT limit=3 结算 % 失败', i; end if;
    n := case when i < 2 then 0 else 1 end;
    if pg_temp.logs(u, 'jobprep_daily') <> n then
      raise exception 'ASSERT limit=3 第 % 次结算日志应为 %，得 %', i, n, pg_temp.logs(u, 'jobprep_daily');
    end if;
  end loop;

  -- 受理时上限是 5，结算前把上限改成 0 / -1，不写。
  perform pg_temp.wipe(u, 'jobprep_daily', 5);
  select * into r from pg_temp.res(u, 'jobprep_daily', '15151515-0000-0000-0000-000000000001', 'z0');
  update quota_config set default_value = 0 where user_id=u and key='jobprep_daily';
  if not quota_settle(r.id, r.token) then raise exception 'ASSERT limit=0 结算应成功'; end if;
  if pg_temp.logs(u, 'jobprep_daily') <> 0 then raise exception 'ASSERT limit=0 不应写'; end if;
  perform pg_temp.wipe(u, 'jobprep_daily', 5);
  select * into r from pg_temp.res(u, 'jobprep_daily', '15151515-0000-0000-0000-000000000001', 'zn');
  update quota_config set default_value = -1 where user_id=u and key='jobprep_daily';
  if not quota_settle(r.id, r.token) then raise exception 'ASSERT limit=-1 结算应成功'; end if;
  if pg_temp.logs(u, 'jobprep_daily') <> 0 then raise exception 'ASSERT limit=-1 不应写'; end if;

  -- 另一 kind、另一用户各自一行。把已有日志挪到昨天后，今天可以再写。
  perform pg_temp.wipe(u, 'jobprep_daily', 1);
  select * into r from pg_temp.res(u, 'jobprep_daily', '15151515-0000-0000-0000-000000000001', 'day');
  if not quota_settle(r.id, r.token) then raise exception 'ASSERT 今日结算失败'; end if;
  perform pg_temp.wipe(u, 'questions_daily', 1);
  select * into r from pg_temp.res(u, 'questions_daily', '15151515-0000-0000-0000-000000000002', 'q');
  if r.warn80 or pg_temp.logs(u, 'questions_daily') <> 0 then raise exception 'ASSERT questions 预留不应写'; end if;
  if not quota_settle(r.id, r.token) then raise exception 'ASSERT questions 结算失败'; end if;
  if pg_temp.logs(u, 'questions_daily') <> 1 or pg_temp.logs(u, 'jobprep_daily') <> 1 then
    raise exception 'ASSERT 两种 kind 各一行';
  end if;
  update quota_warn_log set quota_date = quota_date - 1 where user_id=u and kind='jobprep_daily';
  update quota_reservation set quota_date = quota_date - 1, status='settled'
   where user_id=u and kind='jobprep_daily';
  delete from quota_usage where user_id=u and key='jobprep_daily';
  update quota_config set default_value = 1 where user_id=u and key='jobprep_daily';
  select * into r from pg_temp.res(u, 'jobprep_daily', '15151515-0000-0000-0000-000000000003', 'nextday');
  if not quota_settle(r.id, r.token) then raise exception 'ASSERT 次日结算失败'; end if;
  select count(*) into n from quota_warn_log
   where user_id=u and kind='jobprep_daily' and quota_date=(now() at time zone 'Asia/Shanghai')::date;
  if n <> 1 then raise exception 'ASSERT 次日应新写一行，得 %', n; end if;

  perform pg_temp.wipe(b, 'jobprep_daily', 1);
  select * into r from pg_temp.res(b, 'jobprep_daily', '15151515-0000-0000-0000-000000000099', 'other');
  if not quota_settle(r.id, r.token) then raise exception 'ASSERT 另一用户结算失败'; end if;
  if pg_temp.logs(b, 'jobprep_daily') <> 1 then raise exception 'ASSERT 另一用户应有自己的一行'; end if;

  -- export_daily：预留不写，第 2 次结算写一行（limit=3）。
  perform pg_temp.wipe(u, 'export_daily', 3);
  for i in 1..2 loop
    select * into r from pg_temp.res(u, 'export_daily', null, 'ex'||i);
    if r.id is null or r.warn80 or pg_temp.logs(u, 'export_daily') <> 0 then
      raise exception 'ASSERT export 预留 % 不应写', i;
    end if;
    if not quota_settle(r.id, r.token) then raise exception 'ASSERT export 结算 % 失败', i; end if;
  end loop;
  if pg_temp.logs(u, 'export_daily') <> 1 then raise exception 'ASSERT export 第 2 次结算应写 1 行'; end if;
end $$;
\echo '0015 前滚断言全部通过'
