-- L1-0009 冒烟：任一失败即 ERROR 退出。
-- 仅当 migrations 存在 0009_*.sql 时由 run_empty_db.sh 执行。
\set ON_ERROR_STOP 1

-- 五个 RPC 均为 security invoker；entries_max_value 是读上限的 definer 辅助函数。
do $$
declare
  r record;
  n int;
begin
  if (select value from system_config where key = 'entries_max') is distinct from 'null'::jsonb then
    raise exception 'ASSERT 0009 不得改 entries_max';
  end if;
  select count(*) into n from pg_proc p
    join pg_namespace ns on ns.oid = p.pronamespace
   where ns.nspname = 'public' and p.proname = 'entry_insert_capped';
  if n <> 1 then raise exception 'ASSERT entry_insert_capped 应只有 jsonb 一个签名，得 %', n; end if;

  for r in
    select p.proname, p.prosecdef, coalesce(p.proconfig::text, '') as cfg
      from pg_proc p
      join pg_namespace ns on ns.oid = p.pronamespace
     where ns.nspname = 'public'
       and p.proname in ('entry_insert_capped','category_reorder','space_soft_delete',
                         'onboarding_complete','category_delete_move')
  loop
    if r.prosecdef then
      raise exception 'ASSERT % 应为 security invoker', r.proname;
    end if;
    if r.cfg not like '%search_path=public%' then
      raise exception 'ASSERT % 应 set search_path=public，得 %', r.proname, r.cfg;
    end if;
  end loop;
  if (select count(*) from pg_proc p
        join pg_namespace ns on ns.oid = p.pronamespace
       where ns.nspname = 'public'
         and p.proname in ('entry_insert_capped','category_reorder','space_soft_delete',
                           'onboarding_complete','category_delete_move')) <> 5 then
    raise exception 'ASSERT 五个 RPC 未齐';
  end if;
  if not (select p.prosecdef from pg_proc p
            join pg_namespace ns on ns.oid = p.pronamespace
           where ns.nspname = 'public' and p.proname = 'entries_max_value') then
    raise exception 'ASSERT entries_max_value 应为 security definer';
  end if;

  for r in
    select p.proname, p.oid
      from pg_proc p
      join pg_namespace ns on ns.oid = p.pronamespace
     where ns.nspname = 'public'
       and p.proname in ('entry_insert_capped','category_reorder','space_soft_delete',
                         'onboarding_complete','category_delete_move','entries_max_value')
  loop
    if not has_function_privilege('authenticated', r.oid, 'execute') then
      raise exception 'ASSERT authenticated 应可执行 %', r.proname;
    end if;
    if not has_function_privilege('service_role', r.oid, 'execute') then
      raise exception 'ASSERT service_role 应可执行 %', r.proname;
    end if;
    if has_function_privilege('anon', r.oid, 'execute') then
      raise exception 'ASSERT anon 不应执行 %', r.proname;
    end if;
  end loop;
end $$;

insert into auth.users (id, email) values
  ('a0900009-0009-0009-0009-000000000001', 'a09@x.com'),
  ('b0900009-0009-0009-0009-000000000002', 'b09@x.com'),
  ('c0900009-0009-0009-0009-000000000003', 'c09@x.com'),
  ('d0900009-0009-0009-0009-000000000004', 'd09@x.com'),
  ('e0900009-0009-0009-0009-000000000005', 'e09@x.com');
insert into profile (id, email, agreed_terms_version, agreed_at) values
  ('a0900009-0009-0009-0009-000000000001', 'a09@x.com', 'v1', now()),
  ('b0900009-0009-0009-0009-000000000002', 'b09@x.com', 'v1', now()),
  ('c0900009-0009-0009-0009-000000000003', 'c09@x.com', 'v1', now()),
  ('d0900009-0009-0009-0009-000000000004', 'd09@x.com', 'v1', now()),
  ('e0900009-0009-0009-0009-000000000005', 'e09@x.com', 'v1', now());
insert into space (id, user_id, name, type, is_system) values
  ('a0900009-0009-0009-0009-000000000011', 'a0900009-0009-0009-0009-000000000001', '主空间', 'custom', false),
  ('a0900009-0009-0009-0009-000000000012', 'a0900009-0009-0009-0009-000000000001', '待删', 'custom', false),
  ('a0900009-0009-0009-0009-000000000013', 'a0900009-0009-0009-0009-000000000001', '读书', 'reading', true),
  ('b0900009-0009-0009-0009-000000000021', 'b0900009-0009-0009-0009-000000000002', '他人', 'custom', false),
  ('c0900009-0009-0009-0009-000000000031', 'c0900009-0009-0009-0009-000000000003', '上限', 'custom', false);
insert into category (id, space_id, user_id, name, sort) values
  ('a0900009-0009-0009-0009-000000000111', 'a0900009-0009-0009-0009-000000000011', 'a0900009-0009-0009-0009-000000000001', '甲', 0),
  ('a0900009-0009-0009-0009-000000000112', 'a0900009-0009-0009-0009-000000000011', 'a0900009-0009-0009-0009-000000000001', '乙', 1),
  ('a0900009-0009-0009-0009-000000000113', 'a0900009-0009-0009-0009-000000000011', 'a0900009-0009-0009-0009-000000000001', '丙', 2),
  ('a0900009-0009-0009-0009-000000000121', 'a0900009-0009-0009-0009-000000000012', 'a0900009-0009-0009-0009-000000000001', '待删类', 0),
  ('a0900009-0009-0009-0009-000000000131', 'a0900009-0009-0009-0009-000000000013', 'a0900009-0009-0009-0009-000000000001', '书摘', 0),
  ('b0900009-0009-0009-0009-000000000211', 'b0900009-0009-0009-0009-000000000021', 'b0900009-0009-0009-0009-000000000002', '他人类', 0),
  ('c0900009-0009-0009-0009-000000000311', 'c0900009-0009-0009-0009-000000000031', 'c0900009-0009-0009-0009-000000000003', '默认', 0);
insert into entry (user_id, space_id, category_id, title) values
  ('a0900009-0009-0009-0009-000000000001', 'a0900009-0009-0009-0009-000000000011', 'a0900009-0009-0009-0009-000000000111', 'm1'),
  ('a0900009-0009-0009-0009-000000000001', 'a0900009-0009-0009-0009-000000000011', 'a0900009-0009-0009-0009-000000000111', 'm2'),
  ('a0900009-0009-0009-0009-000000000001', 'a0900009-0009-0009-0009-000000000011', 'a0900009-0009-0009-0009-000000000111', 'm3'),
  ('a0900009-0009-0009-0009-000000000001', 'a0900009-0009-0009-0009-000000000011', 'a0900009-0009-0009-0009-000000000112', 'keep'),
  ('a0900009-0009-0009-0009-000000000001', 'a0900009-0009-0009-0009-000000000012', 'a0900009-0009-0009-0009-000000000121', 'd1'),
  ('a0900009-0009-0009-0009-000000000001', 'a0900009-0009-0009-0009-000000000012', 'a0900009-0009-0009-0009-000000000121', 'd2'),
  ('a0900009-0009-0009-0009-000000000001', 'a0900009-0009-0009-0009-000000000013', 'a0900009-0009-0009-0009-000000000131', 'sys1'),
  ('b0900009-0009-0009-0009-000000000002', 'b0900009-0009-0009-0009-000000000021', 'b0900009-0009-0009-0009-000000000211', 'b1'),
  ('b0900009-0009-0009-0009-000000000002', 'b0900009-0009-0009-0009-000000000021', 'b0900009-0009-0009-0009-000000000211', 'b2'),
  ('b0900009-0009-0009-0009-000000000002', 'b0900009-0009-0009-0009-000000000021', 'b0900009-0009-0009-0009-000000000211', 'b3');
insert into entry (id, user_id, space_id, category_id, title, deleted_at) values
  ('a0900009-0009-0009-0009-000000000411', 'a0900009-0009-0009-0009-000000000001',
   'a0900009-0009-0009-0009-000000000011', 'a0900009-0009-0009-0009-000000000111', '已删', now());

set role anon;
do $$ begin
  begin
    perform entry_insert_capped('{}'::jsonb);
    raise exception 'ASSERT anon 不应能调 entry_insert_capped';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

set role authenticated;
do $$ begin
  begin
    perform 1 from system_config;
    raise exception 'ASSERT authenticated 不应能读 system_config';
  exception when insufficient_privilege then null;
  end;
  if entries_max_value() is not null then
    raise exception 'ASSERT entries_max=null 时 entries_max_value 应为空';
  end if;
  perform set_config('request.jwt.claim.sub', '', false);
  begin
    perform entry_insert_capped('{"title":"x"}'::jsonb);
    raise exception 'ASSERT 无 uid 应拒绝';
  exception when sqlstate 'P0001' then
    if sqlerrm <> 'UNAUTHORIZED' then
      raise exception 'ASSERT 无 uid 应为 UNAUTHORIZED，得 %', sqlerrm;
    end if;
  end;
end $$;

-- 本人：插入、排序、非法迁移。此时 entries_max 仍为 null，插入不受限。
do $$
declare
  ua uuid := 'a0900009-0009-0009-0009-000000000001';
  ub uuid := 'b0900009-0009-0009-0009-000000000002';
  sa uuid := 'a0900009-0009-0009-0009-000000000011';
  sd uuid := 'a0900009-0009-0009-0009-000000000012';
  c1 uuid := 'a0900009-0009-0009-0009-000000000111';
  c2 uuid := 'a0900009-0009-0009-0009-000000000112';
  c3 uuid := 'a0900009-0009-0009-0009-000000000113';
  cd uuid := 'a0900009-0009-0009-0009-000000000121';
  r entry;
  n int;
  s1 int;
  s2 int;
  s3 int;
begin
  perform set_config('request.jwt.claim.sub', ua::text, false);
  r := entry_insert_capped(jsonb_build_object(
    'user_id', ub,
    'space_id', sa,
    'category_id', c3,
    'title', '手动一条',
    'question', '问什么',
    'content_md', '正文',
    'tags', jsonb_build_array('甲', '乙'),
    'difficulty', 'junior',
    'source_type', 'manual',
    'status', 'active',
    'key_points', jsonb_build_array('点1', '点2')
  ));
  if r.id is null or r.user_id <> ua or r.space_id <> sa or r.category_id <> c3
     or r.title <> '手动一条' or r.question <> '问什么' or r.content_md <> '正文'
     or r.tags is distinct from array['甲','乙']::text[]
     or r.difficulty is distinct from 'junior'::difficulty_level
     or r.source_type is distinct from 'manual'::entry_source
     or r.status is distinct from 'active'::entry_status
     or r.key_points <> jsonb_build_array('点1', '点2')
     or r.deleted_at is not null then
    raise exception 'ASSERT 插入结果与入参不一致';
  end if;

  select count(*) into n from entry where user_id = ua and deleted_at is null;
  begin
    perform entry_insert_capped(jsonb_build_object('space_id', sa, 'category_id', c3));
    raise exception 'ASSERT 缺标题应拒绝';
  exception when sqlstate 'P0001' then
    if sqlerrm <> 'VALIDATION_ERROR' then
      raise exception 'ASSERT 缺标题应为 VALIDATION_ERROR，得 %', sqlerrm;
    end if;
  end;
  if (select count(*) from entry where user_id = ua and deleted_at is null) <> n then
    raise exception 'ASSERT 校验失败不应写入';
  end if;

  if category_reorder(sa, array[c3, c1, c2]) is not true then
    raise exception 'ASSERT reorder 应返回 true';
  end if;
  select sort into s1 from category where id = c1;
  select sort into s2 from category where id = c2;
  select sort into s3 from category where id = c3;
  if s3 <> 0 or s1 <> 1 or s2 <> 2 then
    raise exception 'ASSERT 排序应为丙0 甲1 乙2，得 % % %', s3, s1, s2;
  end if;

  begin
    perform category_reorder(sa, array[c1, c2]);
    raise exception 'ASSERT 缺少分类的排序应拒绝';
  exception when sqlstate 'P0001' then
    if sqlerrm <> 'VALIDATION_ERROR' then
      raise exception 'ASSERT 缺分类应为 VALIDATION_ERROR，得 %', sqlerrm;
    end if;
  end;
  begin
    perform category_reorder(sa, array[c1, c1, c2]);
    raise exception 'ASSERT 重复 id 应拒绝';
  exception when sqlstate 'P0001' then
    if sqlerrm <> 'VALIDATION_ERROR' then
      raise exception 'ASSERT 重复 id 应为 VALIDATION_ERROR，得 %', sqlerrm;
    end if;
  end;
  select sort into s1 from category where id = c1;
  select sort into s2 from category where id = c2;
  select sort into s3 from category where id = c3;
  if s3 <> 0 or s1 <> 1 or s2 <> 2 then
    raise exception 'ASSERT 失败的排序不应改 sort';
  end if;

  begin
    perform category_delete_move(c2, cd);
    raise exception 'ASSERT 跨空间迁移应拒绝';
  exception when sqlstate 'P0001' then
    if sqlerrm <> 'VALIDATION_ERROR' then
      raise exception 'ASSERT 跨空间应为 VALIDATION_ERROR，得 %', sqlerrm;
    end if;
  end;
  begin
    perform category_delete_move(c2, c2);
    raise exception 'ASSERT 迁到自身应拒绝';
  exception when sqlstate 'P0001' then
    if sqlerrm <> 'VALIDATION_ERROR' then
      raise exception 'ASSERT 迁到自身应为 VALIDATION_ERROR，得 %', sqlerrm;
    end if;
  end;
  if (select deleted_at from category where id = c2) is not null
     or exists (select 1 from entry where title = 'keep' and category_id <> c2) then
    raise exception 'ASSERT 拒绝迁移时不应改分类或条目';
  end if;
  if (select deleted_at from space where id = sd) is not null then
    raise exception 'ASSERT 尚未删除的空间不应被软删';
  end if;
end $$;

-- 越权：别人的 space / category。
do $$
declare
  ub uuid := 'b0900009-0009-0009-0009-000000000002';
  sa uuid := 'a0900009-0009-0009-0009-000000000011';
  sb uuid := 'b0900009-0009-0009-0009-000000000021';
  ss uuid := 'a0900009-0009-0009-0009-000000000013';
  c1 uuid := 'a0900009-0009-0009-0009-000000000111';
  c2 uuid := 'a0900009-0009-0009-0009-000000000112';
  c3 uuid := 'a0900009-0009-0009-0009-000000000113';
  cb uuid := 'b0900009-0009-0009-0009-000000000211';
  n int;
begin
  perform set_config('request.jwt.claim.sub', ub::text, false);
  select count(*) into n from entry where user_id = ub and deleted_at is null;
  begin
    perform entry_insert_capped(jsonb_build_object('space_id', sa, 'category_id', c1, 'title', '越权'));
    raise exception 'ASSERT 向他人空间插入应拒绝';
  exception when sqlstate 'P0001' then
    if sqlerrm <> 'NOT_FOUND' then
      raise exception 'ASSERT 向他人空间插入应为 NOT_FOUND，得 %', sqlerrm;
    end if;
  end;
  begin
    perform entry_insert_capped(jsonb_build_object('space_id', sb, 'category_id', c1, 'title', '越权'));
    raise exception 'ASSERT 使用他人分类应拒绝';
  exception when sqlstate 'P0001' then
    if sqlerrm <> 'NOT_FOUND' then
      raise exception 'ASSERT 他人分类应为 NOT_FOUND，得 %', sqlerrm;
    end if;
  end;
  if (select count(*) from entry where user_id = ub and deleted_at is null) <> n then
    raise exception 'ASSERT 越权插入不应写入';
  end if;

  begin
    perform category_reorder(sa, array[c3, c1, c2]);
    raise exception 'ASSERT 排序他人空间应拒绝';
  exception when sqlstate 'P0001' then
    if sqlerrm <> 'NOT_FOUND' then
      raise exception 'ASSERT 排序他人空间应为 NOT_FOUND，得 %', sqlerrm;
    end if;
  end;
  begin
    perform category_delete_move(c1, c2);
    raise exception 'ASSERT 迁移他人分类应拒绝';
  exception when sqlstate 'P0001' then
    if sqlerrm <> 'NOT_FOUND' then
      raise exception 'ASSERT 迁移他人分类应为 NOT_FOUND，得 %', sqlerrm;
    end if;
  end;
  begin
    perform category_delete_move(cb, c2);
    raise exception 'ASSERT 迁到他人分类应拒绝';
  exception when sqlstate 'P0001' then
    if sqlerrm <> 'NOT_FOUND' then
      raise exception 'ASSERT 迁到他人分类应为 NOT_FOUND，得 %', sqlerrm;
    end if;
  end;
  if (select deleted_at from category where id = cb) is not null then
    raise exception 'ASSERT 越权迁移不应软删自己的分类';
  end if;
  begin
    perform space_soft_delete(sa);
    raise exception 'ASSERT 删除他人空间应拒绝';
  exception when sqlstate 'P0001' then
    if sqlerrm <> 'NOT_FOUND' then
      raise exception 'ASSERT 删除他人空间应为 NOT_FOUND，得 %', sqlerrm;
    end if;
  end;
  begin
    perform space_soft_delete(ss);
    raise exception 'ASSERT 删除他人系统空间应拒绝';
  exception when sqlstate 'P0001' then
    if sqlerrm <> 'NOT_FOUND' then
      raise exception 'ASSERT 删除他人系统空间应为 NOT_FOUND，得 %', sqlerrm;
    end if;
  end;
end $$;

-- 迁走全部未删条目，并软删空间。越权之后排序与条数应仍在。
do $$
declare
  ua uuid := 'a0900009-0009-0009-0009-000000000001';
  sa uuid := 'a0900009-0009-0009-0009-000000000011';
  sd uuid := 'a0900009-0009-0009-0009-000000000012';
  ss uuid := 'a0900009-0009-0009-0009-000000000013';
  c1 uuid := 'a0900009-0009-0009-0009-000000000111';
  c2 uuid := 'a0900009-0009-0009-0009-000000000112';
  c3 uuid := 'a0900009-0009-0009-0009-000000000113';
  cd uuid := 'a0900009-0009-0009-0009-000000000121';
  cs uuid := 'a0900009-0009-0009-0009-000000000131';
  ed uuid := 'a0900009-0009-0009-0009-000000000411';
  n int;
  s1 int;
  s2 int;
  s3 int;
begin
  perform set_config('request.jwt.claim.sub', ua::text, false);
  select sort into s1 from category where id = c1;
  select sort into s2 from category where id = c2;
  select sort into s3 from category where id = c3;
  if s3 <> 0 or s1 <> 1 or s2 <> 2 then
    raise exception 'ASSERT 越权后排序被改';
  end if;
  select count(*) into n from entry where category_id = c3 and deleted_at is null;
  if n <> 1 then raise exception 'ASSERT 越权后丙类条目数应为 1，得 %', n; end if;

  n := category_delete_move(c1, c2);
  if n <> 3 then raise exception 'ASSERT 应迁走 3 条，得 %', n; end if;
  if exists (select 1 from entry where category_id = c1 and deleted_at is null) then
    raise exception 'ASSERT 源分类仍有未删条目';
  end if;
  if not exists (
    select 1 from entry where id = ed and category_id = c1 and deleted_at is not null
  ) then
    raise exception 'ASSERT 已删条目应留在原分类';
  end if;
  select count(*) into n from entry
   where category_id = c2 and space_id = sa and deleted_at is null;
  if n <> 4 then raise exception 'ASSERT 目标分类应有 4 条未删条目，得 %', n; end if;
  if (select deleted_at from category where id = c1) is null then
    raise exception 'ASSERT 源分类应已软删';
  end if;
  if (select deleted_at from category where id = c2) is not null then
    raise exception 'ASSERT 目标分类不应被软删';
  end if;

  begin
    perform space_soft_delete(ss);
    raise exception 'ASSERT 系统空间应拒绝删除';
  exception when sqlstate 'P0001' then
    if sqlerrm <> 'FORBIDDEN' then
      raise exception 'ASSERT 系统空间应为 FORBIDDEN，得 %', sqlerrm;
    end if;
  end;
  if (select deleted_at from space where id = ss) is not null
     or (select deleted_at from category where id = cs) is not null
     or not exists (select 1 from entry where space_id = ss and title = 'sys1' and deleted_at is null) then
    raise exception 'ASSERT 拒绝删除系统空间时不应改其子行';
  end if;

  perform space_soft_delete(sd);
  if (select deleted_at from space where id = sd) is null
     or (select deleted_at from category where id = cd) is null
     or exists (select 1 from entry where space_id = sd and deleted_at is null) then
    raise exception 'ASSERT 空间软删应同时软删分类和条目';
  end if;
  if (select deleted_at from space where id = sa) is not null
     or exists (select 1 from entry where space_id = sa and title = 'keep' and deleted_at is not null) then
    raise exception 'ASSERT 软删不应波及其它空间';
  end if;
  begin
    perform space_soft_delete(sd);
    raise exception 'ASSERT 重复软删应拒绝';
  exception when sqlstate 'P0001' then
    if sqlerrm <> 'NOT_FOUND' then
      raise exception 'ASSERT 重复软删应为 NOT_FOUND，得 %', sqlerrm;
    end if;
  end;
end $$;

-- 引导：失败回滚、成功落库、再次调用不重复。
do $$
declare
  ud uuid := 'd0900009-0009-0009-0009-000000000004';
  n int;
  ob boolean;
  roles role_key[];
  sys boolean;
  st space_type;
  rk role_key;
  s int;
begin
  perform set_config('request.jwt.claim.sub', ud::text, false);
  begin
    perform 1 from onboarding_complete(array['dw']::role_key[], '[{"name":"x","type":"nope"}]'::jsonb);
    raise exception 'ASSERT 非法 type 应拒绝';
  exception when sqlstate 'P0001' then
    if sqlerrm <> 'VALIDATION_ERROR' then
      raise exception 'ASSERT 非法 type 应为 VALIDATION_ERROR，得 %', sqlerrm;
    end if;
  end;
  if exists (select 1 from space where user_id = ud) or (select onboarded from profile where id = ud) then
    raise exception 'ASSERT 失败的引导不应落库';
  end if;

  select count(*) into n from onboarding_complete(
    array['dw']::role_key[],
    jsonb_build_array(
      jsonb_build_object('name', '读书', 'type', 'reading', 'is_system', false,
                         'categories', jsonb_build_array('书摘', '感悟')),
      jsonb_build_object('name', '数仓', 'type', 'role', 'role_key', 'dw', 'is_system', true,
                         'categories', jsonb_build_array('建模', 'ETL'))
    ));
  if n <> 2 then raise exception 'ASSERT 引导应返回 2 个空间，得 %', n; end if;
  select onboarded, target_roles into ob, roles from profile where id = ud;
  if ob is not true or roles is distinct from array['dw']::role_key[] then
    raise exception 'ASSERT 引导后 onboarded/target_roles 不对';
  end if;
  select is_system, sort into sys, s from space where user_id = ud and name = '读书';
  if sys is not true or s <> 0 then raise exception 'ASSERT 读书空间应为系统空间且 sort=0'; end if;
  select is_system, type, role_key, sort into sys, st, rk, s
    from space where user_id = ud and name = '数仓';
  if sys or st is distinct from 'role'::space_type or rk is distinct from 'dw'::role_key or s <> 1 then
    raise exception 'ASSERT 岗位空间不应因请求体变成系统空间';
  end if;
  select sort into s from category where user_id = ud and name = '书摘';
  if s <> 0 then raise exception 'ASSERT 第一个分类 sort 应为 0'; end if;
  select sort into s from category where user_id = ud and name = '感悟';
  if s <> 1 then raise exception 'ASSERT 第二个分类 sort 应为 1'; end if;
  select count(*) into n from category where user_id = ud and deleted_at is null;
  if n <> 4 then raise exception 'ASSERT 引导应建 4 个分类，得 %', n; end if;

  select count(*) into n from onboarding_complete(
    array['bigdata']::role_key[],
    jsonb_build_array(jsonb_build_object('name', '另一个', 'type', 'custom')));
  if n <> 0 then raise exception 'ASSERT 二次引导应返回空，得 %', n; end if;
  select count(*) into n from space where user_id = ud and deleted_at is null;
  if n <> 2 then raise exception 'ASSERT 二次引导不应新增空间，得 %', n; end if;
  select onboarded, target_roles into ob, roles from profile where id = ud;
  if ob is not true or roles is distinct from array['dw']::role_key[] then
    raise exception 'ASSERT 二次引导不应改 profile';
  end if;
end $$;

do $$
declare
  ue uuid := 'e0900009-0009-0009-0009-000000000005';
begin
  perform set_config('request.jwt.claim.sub', ue::text, false);
  begin
    perform 1 from onboarding_complete(
      '{}'::role_key[],
      jsonb_build_array(
        jsonb_build_object('name', '重复', 'type', 'custom'),
        jsonb_build_object('name', '重复', 'type', 'custom')));
    raise exception 'ASSERT 重名应拒绝';
  exception when sqlstate 'P0001' then
    if sqlerrm <> 'CONFLICT_NAME_EXISTS' then
      raise exception 'ASSERT 重名应为 CONFLICT_NAME_EXISTS，得 %', sqlerrm;
    end if;
  end;
  if (select onboarded from profile where id = ue) or exists (select 1 from space where user_id = ue) then
    raise exception 'ASSERT 重名失败应整笔回滚';
  end if;
end $$;
reset role;

do $$ begin
  if (select onboarded from profile where id = 'b0900009-0009-0009-0009-000000000002') then
    raise exception 'ASSERT 引导不应改他人 profile';
  end if;
  if (select count(*) from space
       where user_id = 'b0900009-0009-0009-0009-000000000002' and deleted_at is null) <> 1 then
    raise exception 'ASSERT 引导不应改他人空间';
  end if;
end $$;

-- 他人已有条目。上限按用户计：uc 从 0 开始，N=2 时第 2 条成功、第 3 条拒绝。
do $$ declare n int; begin
  select count(*) into n from entry
   where user_id = 'b0900009-0009-0009-0009-000000000002' and deleted_at is null;
  if n < 2 then raise exception 'ASSERT 他人条目夹具不足，无法证明按用户计数'; end if;
end $$;
update system_config set value = '2'::jsonb where key = 'entries_max';
set role authenticated;
do $$
declare
  uc uuid := 'c0900009-0009-0009-0009-000000000003';
  sc uuid := 'c0900009-0009-0009-0009-000000000031';
  cc uuid := 'c0900009-0009-0009-0009-000000000311';
  n int;
begin
  perform set_config('request.jwt.claim.sub', uc::text, false);
  if entries_max_value() is distinct from 2 then
    raise exception 'ASSERT authenticated 应读到上限 2，得 %', entries_max_value();
  end if;
  perform entry_insert_capped(jsonb_build_object('space_id', sc, 'category_id', cc, 'title', 'n1'));
  perform entry_insert_capped(jsonb_build_object('space_id', sc, 'category_id', cc, 'title', 'n2'));
  begin
    perform entry_insert_capped(jsonb_build_object('space_id', sc, 'category_id', cc, 'title', 'n3'));
    raise exception 'ASSERT 第 3 条应拒绝';
  exception when sqlstate 'P0001' then
    if sqlerrm <> 'ENTRIES_LIMIT' then
      raise exception 'ASSERT 超限应为 ENTRIES_LIMIT，得 %', sqlerrm;
    end if;
  end;
  select count(*) into n from entry where user_id = uc and deleted_at is null;
  if n <> 2 then raise exception 'ASSERT 超限后应仍为 2 条，得 %', n; end if;
end $$;
reset role;

update system_config set value = 'null'::jsonb where key = 'entries_max';
set role authenticated;
do $$
declare
  uc uuid := 'c0900009-0009-0009-0009-000000000003';
  sc uuid := 'c0900009-0009-0009-0009-000000000031';
  cc uuid := 'c0900009-0009-0009-0009-000000000311';
  n int;
begin
  perform set_config('request.jwt.claim.sub', uc::text, false);
  if entries_max_value() is not null then
    raise exception 'ASSERT 恢复 null 后应不限制';
  end if;
  perform entry_insert_capped(jsonb_build_object('space_id', sc, 'category_id', cc, 'title', 'n3'));
  select count(*) into n from entry where user_id = uc and deleted_at is null;
  if n <> 3 then raise exception 'ASSERT null 上限应允许超过原先的 2，得 %', n; end if;
end $$;
reset role;

update system_config set value = '1'::jsonb where key = 'entries_max';
set role authenticated;
do $$
declare
  uc uuid := 'c0900009-0009-0009-0009-000000000003';
  sc uuid := 'c0900009-0009-0009-0009-000000000031';
  cc uuid := 'c0900009-0009-0009-0009-000000000311';
  n int;
begin
  perform set_config('request.jwt.claim.sub', uc::text, false);
  update entry set deleted_at = now() where user_id = uc and deleted_at is null;
  perform entry_insert_capped(jsonb_build_object('space_id', sc, 'category_id', cc, 'title', 'n4'));
  begin
    perform entry_insert_capped(jsonb_build_object('space_id', sc, 'category_id', cc, 'title', 'n5'));
    raise exception 'ASSERT 软删后第 2 条应拒绝';
  exception when sqlstate 'P0001' then
    if sqlerrm <> 'ENTRIES_LIMIT' then
      raise exception 'ASSERT 软删后超限应为 ENTRIES_LIMIT，得 %', sqlerrm;
    end if;
  end;
  select count(*) into n from entry where user_id = uc and deleted_at is null;
  if n <> 1 then raise exception 'ASSERT 已软删条目不应占上限，未删应为 1，得 %', n; end if;
end $$;
reset role;

update system_config set value = 'null'::jsonb where key = 'entries_max';
-- 钩子 12 库内口径：U1(uc) 用户级覆盖 N=2 → 第 3 条 ENTRIES_LIMIT；U2(ua) 不受影响；
-- 过期覆盖忽略；用户级优先于全局；app_env=production 时忽略全部覆盖。
do $$ begin
  if (select value from system_config where key = 'app_env') is distinct from '"production"'::jsonb then
    raise exception 'ASSERT 0009 应把 app_env 缺省种成 production（失败安全）';
  end if;
end $$;
update system_config set value = '"staging"'::jsonb where key = 'app_env';
insert into test_config_override (key, value, scope_user_id, expires_at) values
  ('entries_max', '2', 'c0900009-0009-0009-0009-000000000003', now() + interval '1 hour'),
  ('entries_max', '0', 'a0900009-0009-0009-0009-000000000001', now() - interval '1 second'),
  ('entries_max', '100', null, null);
set role authenticated;
do $$
declare
  uc uuid := 'c0900009-0009-0009-0009-000000000003';
  sc uuid := 'c0900009-0009-0009-0009-000000000031';
  cc uuid := 'c0900009-0009-0009-0009-000000000311';
  ua uuid := 'a0900009-0009-0009-0009-000000000001';
  sa uuid := 'a0900009-0009-0009-0009-000000000011';
  c2 uuid := 'a0900009-0009-0009-0009-000000000112';
  n int;
begin
  perform set_config('request.jwt.claim.sub', uc::text, false);
  if entries_max_value() is distinct from 2 then
    raise exception 'ASSERT U1 用户级覆盖应为 2（优先于全局 100），得 %', entries_max_value(); end if;
  perform set_config('request.jwt.claim.sub', ua::text, false);
  if entries_max_value() is distinct from 100 then
    raise exception 'ASSERT U2 调用只应看到自己的上限（过期覆盖忽略→全局 100），不得看到 U1 的 2，得 %', entries_max_value(); end if;
  perform set_config('request.jwt.claim.sub', uc::text, false);
  update entry set deleted_at = now() where user_id = uc and deleted_at is null;
  perform entry_insert_capped(jsonb_build_object('space_id', sc, 'category_id', cc, 'title', 'o1'));
  perform entry_insert_capped(jsonb_build_object('space_id', sc, 'category_id', cc, 'title', 'o2'));
  begin
    perform entry_insert_capped(jsonb_build_object('space_id', sc, 'category_id', cc, 'title', 'o3'));
    raise exception 'ASSERT U1 覆盖 N=2 时第 3 条应拒绝';
  exception when sqlstate 'P0001' then
    if sqlerrm <> 'ENTRIES_LIMIT' then
      raise exception 'ASSERT U1 覆盖超限应为 ENTRIES_LIMIT，得 %', sqlerrm; end if;
  end;
  perform set_config('request.jwt.claim.sub', ua::text, false);
  select count(*) into n from entry where user_id = ua and deleted_at is null;
  if n < 2 then raise exception 'ASSERT U2 夹具不足'; end if;
  perform entry_insert_capped(jsonb_build_object('space_id', sa, 'category_id', c2, 'title', 'u2-free'));
end $$;
reset role;
update system_config set value = '"production"'::jsonb where key = 'app_env';
set role authenticated;
do $$
declare
  uc uuid := 'c0900009-0009-0009-0009-000000000003';
  sc uuid := 'c0900009-0009-0009-0009-000000000031';
  cc uuid := 'c0900009-0009-0009-0009-000000000311';
  n int;
begin
  perform set_config('request.jwt.claim.sub', uc::text, false);
  if entries_max_value() is not null then
    raise exception 'ASSERT production 下应忽略覆盖，得 %', entries_max_value(); end if;
  perform set_config('request.jwt.claim.sub', uc::text, false);
  perform entry_insert_capped(jsonb_build_object('space_id', sc, 'category_id', cc, 'title', 'o3'));
  select count(*) into n from entry where user_id = uc and deleted_at is null;
  if n <> 3 then raise exception 'ASSERT production 下 U1 应可写第 3 条，得 %', n; end if;
end $$;
reset role;
-- app_env 白名单：仅 staging/dev 读覆盖；缺失、json null、空串、prod-typo、prod、production 均忽略
do $$
declare
  uc uuid := 'c0900009-0009-0009-0009-000000000003';
  e text;
begin
  delete from system_config where key = 'app_env';
  perform set_config('request.jwt.claim.sub', uc::text, false);
  if entries_max_value() is not null then
    raise exception 'ASSERT app_env 缺失时应忽略覆盖，得 %', entries_max_value(); end if;
  insert into system_config (key, value) values ('app_env', 'null'::jsonb);
  if entries_max_value() is not null then
    raise exception 'ASSERT app_env 为 null 时应忽略覆盖，得 %', entries_max_value(); end if;
  foreach e in array array['', 'prod-typo', 'prod', 'production', 'Staging'] loop
    update system_config set value = to_jsonb(e) where key = 'app_env';
    if entries_max_value() is not null then
      raise exception 'ASSERT app_env=% 时应忽略覆盖，得 %', e, entries_max_value(); end if;
  end loop;
  foreach e in array array['staging', 'dev'] loop
    update system_config set value = to_jsonb(e) where key = 'app_env';
    if entries_max_value() is distinct from 2 then
      raise exception 'ASSERT app_env=% 时应读 U1 覆盖 2，得 %', e, entries_max_value(); end if;
  end loop;
  update system_config set value = '"production"'::jsonb where key = 'app_env';
end $$;
delete from test_config_override where key = 'entries_max';
set role service_role;
do $$
declare
  ua uuid := 'a0900009-0009-0009-0009-000000000001';
  sa uuid := 'a0900009-0009-0009-0009-000000000011';
  c2 uuid := 'a0900009-0009-0009-0009-000000000112';
  r entry;
begin
  perform set_config('request.jwt.claim.sub', ua::text, false);
  r := entry_insert_capped(jsonb_build_object('space_id', sa, 'category_id', c2, 'title', '服务端一条'));
  if r.user_id <> ua or r.title <> '服务端一条' or r.category_id <> c2 then
    raise exception 'ASSERT service_role 插入应归属 jwt 中的用户';
  end if;
end $$;
reset role;

do $$ begin
  perform set_config('request.jwt.claim.sub', '', false);
  if (select value from system_config where key = 'entries_max') is distinct from 'null'::jsonb then
    raise exception 'ASSERT 冒烟结束应把 entries_max 恢复为 null';
  end if;
end $$;
-- 测试补充：entries_max_value 必须 security definer 且固定 search_path=public
do $$
declare r record;
begin
  select p.prosecdef, p.proconfig into r from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'entries_max_value' and p.pronargs = 0;
  if not found then raise exception 'ASSERT entries_max_value() 不存在'; end if;
  if not r.prosecdef then raise exception 'ASSERT entries_max_value 应为 security definer'; end if;
  if r.proconfig is null or not ('search_path=public' = any(r.proconfig)) then
    raise exception 'ASSERT entries_max_value 应 set search_path = public，实际 %', r.proconfig;
  end if;
end $$;
\echo '0009 断言全部通过'
-- entries_max_value() 无参：不存在可传他人 uid 的版本；anon 无执行权
do $$
begin
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'public' and p.proname = 'entries_max_value' and p.pronargs > 0) then
    raise exception 'ASSERT 不应存在带参数的 entries_max_value';
  end if;
end $$;
set role anon;
do $$
begin
  perform entries_max_value();
  raise exception 'ASSERT anon 不应能调 entries_max_value';
exception when insufficient_privilege then null;
end $$;
reset role;
