-- BE-3/BE-14 迁移 0008 断言：任一失败即 ERROR 退出
\set ON_ERROR_STOP 1
do $$ declare n int; begin
  select count(*) into n from information_schema.columns where table_name='llm_call_log' and column_name in ('job_card_id','attempt');
  if n <> 2 then raise exception 'ASSERT llm_call_log 新列 %/2', n; end if;
  select count(*) into n from system_config where key in ('model_routes','llm_max_retries','llm_timeout_ms','job_cards_max','entries_max');
  if n <> 5 then raise exception 'ASSERT system_config 种子 %/5', n; end if;
  if (select value from system_config where key='entries_max') is distinct from 'null'::jsonb then raise exception 'ASSERT entries_max 应为 jsonb null'; end if;
  if (select value->'job_analyze'->>'fallback' from system_config where key='model_routes') <> 'grok-4.3' then raise exception 'ASSERT model_routes'; end if;
  select count(*) into n from pg_class where relname in ('test_config_override','rate_limit_counter') and relrowsecurity;
  if n <> 2 then raise exception 'ASSERT 新表 RLS %/2', n; end if;
  if col_description('upload_file'::regclass, (select attnum from pg_attribute where attrelid='upload_file'::regclass and attname='file_deleted_at')) not like '原文件%' then
    raise exception 'ASSERT file_deleted_at 注释'; end if;
  begin insert into llm_call_log(scene,model,reasoning,tokens_in,tokens_cached,tokens_out,cost_usd,latency_ms,ok,attempt) values ('qa','grok-4.3','low',0,0,0,0,0,true,0);
    raise exception 'ASSERT attempt=0 应被拒'; exception when check_violation then null; end;
end $$;

-- 80% 提醒：0015 之后 quota_reserve 不再返回 warn80、也不写 quota_warn_log。
-- 阈值落在第几次由 smoke_0015.sql 在结算时断言。这里只锁预留串全是放行或超限。
insert into auth.users values ('33333333-3333-3333-3333-333333333333','c@x.com') on conflict do nothing;
insert into profile(id,email,agreed_terms_version,agreed_at) values ('33333333-3333-3333-3333-333333333333','c@x.com','v1',now()) on conflict do nothing;
insert into job_card(id,user_id,title,jd_text)
  select ('cccccccc-0000-0000-0000-' || lpad(g::text,12,'0'))::uuid,'33333333-3333-3333-3333-333333333333','卡'||g,repeat('JD',30) from generate_series(1,12) g;
create or replace function pg_temp.warn_seq(p_limit int, p_n int) returns text language plpgsql as $$
declare u uuid := '33333333-3333-3333-3333-333333333333'; s text := ''; w boolean; rid uuid; i int;
begin
  delete from quota_reservation where user_id=u; delete from quota_usage where user_id=u; delete from quota_warn_log where user_id=u;
  delete from quota_config where user_id=u and key='jobprep_daily';
  insert into quota_config(key,default_value,user_id) values ('jobprep_daily',p_limit,u);
  for i in 1..p_n loop
    select q.id, q.warn80 into rid, w from quota_reserve(u,'jobprep_daily',('cccccccc-0000-0000-0000-'||lpad(i::text,12,'0'))::uuid,'t'||p_limit||'_'||i) q;
    s := s || case when rid is null then 'x' when w then 'W' else '.' end;
  end loop;
  return s;
end $$;
do $$ declare s text; u uuid := '33333333-3333-3333-3333-333333333333'; w boolean; rid uuid; begin
  s := pg_temp.warn_seq(1,2);  if s <> '.x' then raise exception 'ASSERT limit=1 预留不告警，得 %', s; end if;
  s := pg_temp.warn_seq(3,4);  if s <> '...x' then raise exception 'ASSERT limit=3 预留不告警，得 %', s; end if;
  s := pg_temp.warn_seq(5,5);  if s <> '.....' then raise exception 'ASSERT limit=5 预留不告警，得 %', s; end if;
  s := pg_temp.warn_seq(10,10); if s <> '..........' then raise exception 'ASSERT limit=10 预留不告警，得 %', s; end if;
  if (select count(*) from quota_warn_log where user_id=u) <> 0 then
    raise exception 'ASSERT 预留序列不应留下 quota_warn_log';
  end if;
  -- 次日重置：把今天的预留挪到昨天。再预留应成功，且仍不告警。
  update quota_reservation set quota_date = quota_date - 1 where user_id=u;
  update quota_warn_log set quota_date = quota_date - 1 where user_id=u;
  delete from quota_config where user_id=u and key='jobprep_daily';
  insert into quota_config(key,default_value,user_id) values ('jobprep_daily',1,u);
  update quota_reservation set status='settled' where user_id=u and status='reserved';
  select q.id, q.warn80 into rid, w from quota_reserve(u,'jobprep_daily','cccccccc-0000-0000-0000-000000000011','next_day') q;
  if rid is null or w then raise exception 'ASSERT 次日预留应成功且 warn80=false'; end if;
  -- 幂等重放返回原 id、warn80=false
  select q.warn80 into w from quota_reserve(u,'jobprep_daily','cccccccc-0000-0000-0000-000000000011','next_day') q;
  if w then raise exception 'ASSERT 幂等重放 warn80 应为 false'; end if;
end $$;

-- 限流函数
do $$ declare r record; i int; begin
  for i in 1..3 loop select * into r from rate_limit_hit('smoke:k', 3, 60); if not r.ok then raise exception 'ASSERT 第 % 次应放行', i; end if; end loop;
  select * into r from rate_limit_hit('smoke:k', 3, 60);
  if r.ok or r.retry_after < 1 or r.retry_after > 60 then raise exception 'ASSERT 超限应拒绝且 retry_after∈[1,60]，得 % %', r.ok, r.retry_after; end if;
  select * into r from rate_limit_hit('smoke:other', 3, 60); if not r.ok then raise exception 'ASSERT 不同 key 独立'; end if;
end $$;
set role authenticated;
do $$ begin
  begin perform rate_limit_hit('x',1,1); raise exception 'ASSERT authenticated 不应能调 rate_limit_hit';
  exception when insufficient_privilege then null; end;
  begin perform 1 from test_config_override; raise exception 'ASSERT test_config_override 不应可读';
  exception when insufficient_privilege then null; end;
  begin perform entry_within_cap('33333333-3333-3333-3333-333333333333'); raise exception 'ASSERT authenticated 不应能调 entry_within_cap';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

-- entries_max=null：不设 10000 硬顶，第 10001 条可写
do $$
declare
  u uuid := '44444444-4444-4444-4444-444444444444';
  s uuid := 'dddddddd-0000-0000-0000-000000000001';
  c uuid := 'dddddddd-0000-0000-0000-000000000002';
  n int;
begin
  if (select value from system_config where key = 'entries_max') is distinct from 'null'::jsonb then
    raise exception 'ASSERT entries_max 应为 jsonb null';
  end if;
  insert into auth.users values (u, 'd@x.com') on conflict do nothing;
  insert into profile(id, email, agreed_terms_version, agreed_at) values (u, 'd@x.com', 'v1', now()) on conflict do nothing;
  insert into space(id, user_id, name, type) values (s, u, '条目空间', 'custom');
  insert into category(id, space_id, user_id, name) values (c, s, u, '默认');
  insert into entry(user_id, space_id, category_id, title)
  select u, s, c, 'e' || g from generate_series(1, 10000) g;
  if not entry_within_cap(u) then
    raise exception 'ASSERT entries_max=null 时已有 10000 条仍应允许第 10001 条';
  end if;
  insert into entry(user_id, space_id, category_id, title) values (u, s, c, 'e10001');
  select count(*) into n from entry where user_id = u and deleted_at is null;
  if n <> 10001 then raise exception 'ASSERT 第 10001 条应写入，实际 %', n; end if;
  if not entry_within_cap(u) then raise exception 'ASSERT 写入第 10001 条后 null 上限仍不拦截'; end if;
end $$;
\echo '0008 断言全部通过'
