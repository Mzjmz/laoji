-- BE-1 冒烟断言：任一失败即 ERROR 退出（ON_ERROR_STOP）
\set ON_ERROR_STOP 1
do $$ declare n int; begin
  select count(*) into n from pg_class c join pg_namespace s on s.oid=c.relnamespace
   where s.nspname='public' and c.relkind='r' and not c.relrowsecurity;
  if n <> 0 then raise exception 'ASSERT 存在未开 RLS 的 public 表: %', n; end if;
  select count(*) into n from storage.buckets where id in ('uploads','ppt','exports') and public = false;
  if n <> 3 then raise exception 'ASSERT 私有桶数量=% 期望 3', n; end if;
end $$;
insert into auth.users values ('11111111-1111-1111-1111-111111111111','a@x.com'),('22222222-2222-2222-2222-222222222222','b@x.com');
insert into profile(id,email,agreed_terms_version,agreed_at) values
 ('11111111-1111-1111-1111-111111111111','a@x.com','v1',now()),('22222222-2222-2222-2222-222222222222','b@x.com','v1',now());
insert into job_card(id,user_id,title,jd_text) values ('aaaaaaaa-0000-0000-0000-000000000001','11111111-1111-1111-1111-111111111111','数据开发',repeat('JD',30));
insert into storage.objects(bucket_id,name) values ('uploads','11111111-1111-1111-1111-111111111111/r.pdf');
do $$ declare r uuid; t0 uuid; t1 uuid; u int; rv int; j jsonb; begin
  -- 只断言 0003 起的预留 id。0003 返回 uuid；0008 改为 (id, warn80) 后仍只取 id，不断言 warn80。
  select to_jsonb(quota_reserve('11111111-1111-1111-1111-111111111111','jobprep_daily','aaaaaaaa-0000-0000-0000-000000000001','t1')) into j;
  if j is null or j = 'null'::jsonb then
    raise exception 'ASSERT 预留应成功';
  elsif jsonb_typeof(j) = 'object' then
    r := nullif(j->>'id', '')::uuid;
  else
    r := nullif(j #>> '{}', '')::uuid;
  end if;
  if r is null then raise exception 'ASSERT 预留 id 为空'; end if;
  select lease_token into t0 from quota_reservation where id=r;
  if not quota_step2_failed(r,t0) then raise exception 'ASSERT step2_failed 应成功'; end if;
  if quota_settle(r,t0) then raise exception 'ASSERT 旧 token 迟到结算应被拒绝（BE-R-02）'; end if;
  t1 := quota_retry_start(r);
  if t1 is null or t1 = t0 then raise exception 'ASSERT 重试应换新 token'; end if;
  if not quota_settle(r,t1) then raise exception 'ASSERT 新 token 结算应成功'; end if;
  select used, reserved into u, rv from quota_usage where user_id='11111111-1111-1111-1111-111111111111';
  if u <> 1 or rv <> 0 then raise exception 'ASSERT quota_usage used=% reserved=%，期望 1/0', u, rv; end if;
end $$;
set role authenticated;
select set_config('request.jwt.claim.sub','22222222-2222-2222-2222-222222222222',false);
do $$ declare n int; begin
  select count(*) into n from quota_reservation; if n<>0 then raise exception 'ASSERT B 可见 A 的预留'; end if;
  select count(*) into n from job_card;          if n<>0 then raise exception 'ASSERT B 可见 A 的卡'; end if;
  select count(*) into n from storage.objects;   if n<>0 then raise exception 'ASSERT B 可见 A 的文件'; end if;
  begin perform 1 from quota_warn_log; raise exception 'ASSERT quota_warn_log 不应可读';
  exception when insufficient_privilege then null; end;
end $$;
select set_config('request.jwt.claim.sub','11111111-1111-1111-1111-111111111111',false);
do $$ declare n int; begin
  select count(*) into n from storage.objects; if n<>1 then raise exception 'ASSERT A 应可见本人文件 1 个，实际 %', n; end if;
end $$;
reset role;
\echo 'BE-1 冒烟断言全部通过'
