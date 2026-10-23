-- 任务: L1-0009｜作者: opcs-后端开发｜日期: 2026-10-23
-- 目的: 五个用户态 RPC（security invoker，受 RLS）：带上限插入条目、分类排序、
--       空间软删除、首次引导落库、删除分类并把未删条目迁到同空间目标分类。
--       错误一律 raise exception，sqlstate P0001，message 为稳定 code（API 映射扁平 {code,message,details?}）。
--       code：UNAUTHORIZED / NOT_FOUND / FORBIDDEN / VALIDATION_ERROR / CONFLICT_NAME_EXISTS / ENTRIES_LIMIT。
--       已引导再次调用 onboarding_complete 不抛错，返回空集合（幂等；API 可映射 409）。
-- 不改 0001–0008，不改 system_config.entries_max（0008 已种 jsonb null = 不限制）。
-- 回滚（前滚脚本）:
--   drop function if exists entry_insert_capped(jsonb);
--   drop function if exists category_reorder(uuid, uuid[]);
--   drop function if exists space_soft_delete(uuid);
--   drop function if exists onboarding_complete(role_key[], jsonb);
--   drop function if exists category_delete_move(uuid, uuid);
--   drop function if exists entries_max_value();

-- system_config 对 authenticated 无表权限（0005）。五个 RPC 保持 invoker，不能自己读上限。
-- 此辅助函数只返回某用户的 entries_max 整数或 null（null / jsonb null / 非数字 = 不限制），不暴露其它配置。
-- 口径与钩子 12（web/src/server/testConfig/resolve.ts）一致：
--   用户级测试覆盖 → 全局测试覆盖 → system_config 正式值 → 默认 null；过期覆盖忽略。
--   测试覆盖只在 system_config.app_env 恰为 'staging' 或 'dev' 时生效（白名单，库内判定，不读 TS 环境变量）；
--   缺省按 production 处理（失败安全），staging/dev 由运维把 app_env 改成对应值。
-- 口径与 entry_within_cap 一致：未删除条数 < 上限才允许再写。
insert into system_config (key, value) values ('app_env', '"production"') on conflict (key) do nothing;
drop function if exists entries_max_value(uuid);  -- 旧带参版本（可读他人上限），重复执行安全
create or replace function entries_max_value()
returns int
language plpgsql
stable
security definer
set search_path = public
as $fn$
declare
  v jsonb;
  v_env text;
  p_user_id uuid := auth.uid();  -- 只读调用者自己的覆盖，不接受外部 uid
begin
  select value #>> '{}' into v_env from system_config where key = 'app_env';
  if v_env in ('staging', 'dev') then  -- 白名单：缺失/null/空串/未知值/production 一律不读覆盖
    select o.value into v
      from test_config_override o
     where o.key = 'entries_max'
       and (o.scope_user_id = p_user_id or o.scope_user_id is null)
       and (o.expires_at is null or o.expires_at > now())
     order by (o.scope_user_id is null), o.updated_at desc
     limit 1;
  end if;
  if v is null then  -- 无有效覆盖（jsonb null 覆盖 = 显式不限制，不回落）
    select value into v from system_config where key = 'entries_max';
  end if;
  if v is null or v = 'null'::jsonb or jsonb_typeof(v) <> 'number' then
    return null;
  end if;
  return floor((v #>> '{}')::numeric)::int;
end
$fn$;
-- 不对 authenticated 撤权：五个 invoker RPC 以调用者身份执行，需要 EXECUTE 才能调用本 definer 辅助函数。
revoke all on function entries_max_value() from public, anon;
grant execute on function entries_max_value() to authenticated, service_role;

-- 草稿签名 (jsonb, int) 的 p_max 作废：上限只读 system_config。
drop function if exists entry_insert_capped(jsonb, int);
drop function if exists entry_insert_capped(jsonb);
create or replace function entry_insert_capped(p_row jsonb)
returns entry
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_uid uuid := auth.uid();
  v_space uuid;
  v_cat uuid;
  v_cap int;
  v_n int;
  v_tags text[] := '{}'::text[];
  v_points jsonb := '[]'::jsonb;
  v_diff difficulty_level;
  v_source entry_source := 'manual';
  v_status entry_status := 'draft';
  v_ref uuid;
  v_tags_j jsonb;
  r entry;
begin
  if v_uid is null then
    raise exception 'UNAUTHORIZED' using errcode = 'P0001';
  end if;
  if p_row is null or jsonb_typeof(p_row) <> 'object' then
    raise exception 'VALIDATION_ERROR' using errcode = 'P0001';
  end if;

  v_space := nullif(p_row->>'space_id', '')::uuid;
  v_cat := nullif(p_row->>'category_id', '')::uuid;
  if v_space is null or v_cat is null then
    raise exception 'VALIDATION_ERROR' using errcode = 'P0001';
  end if;
  if nullif(p_row->>'difficulty', '') is not null then
    v_diff := (p_row->>'difficulty')::difficulty_level;
  end if;
  if nullif(p_row->>'source_type', '') is not null then
    v_source := (p_row->>'source_type')::entry_source;
  end if;
  if nullif(p_row->>'status', '') is not null then
    v_status := (p_row->>'status')::entry_status;
  end if;
  if nullif(p_row->>'source_ref_id', '') is not null then
    v_ref := (p_row->>'source_ref_id')::uuid;
  end if;

  v_tags_j := p_row->'tags';
  if v_tags_j is null or v_tags_j = 'null'::jsonb then
    v_tags := '{}'::text[];
  elsif jsonb_typeof(v_tags_j) <> 'array' then
    raise exception 'VALIDATION_ERROR' using errcode = 'P0001';
  else
    select coalesce(array_agg(t.x order by t.ord), '{}'::text[]) into v_tags
      from jsonb_array_elements_text(v_tags_j) with ordinality as t(x, ord);
    v_tags := coalesce(v_tags, '{}'::text[]);
  end if;

  if p_row->'key_points' is null or p_row->'key_points' = 'null'::jsonb then
    v_points := '[]'::jsonb;
  elsif jsonb_typeof(p_row->'key_points') <> 'array' then
    raise exception 'VALIDATION_ERROR' using errcode = 'P0001';
  else
    v_points := p_row->'key_points';
  end if;

  -- 与本用户其它插入串行，count 与 insert 同一事务。锁在校验归属之前，避免和软删互相死锁。
  perform pg_advisory_xact_lock(hashtext('entry:' || v_uid::text));

  if not exists (
    select 1 from space s
     where s.id = v_space and s.user_id = v_uid and s.deleted_at is null
  ) then
    raise exception 'NOT_FOUND' using errcode = 'P0001';
  end if;
  if not exists (
    select 1 from category c
     where c.id = v_cat and c.space_id = v_space and c.user_id = v_uid and c.deleted_at is null
  ) then
    raise exception 'NOT_FOUND' using errcode = 'P0001';
  end if;

  v_cap := entries_max_value();
  if v_cap is not null then
    select count(*)::int into v_n
      from entry e
     where e.user_id = v_uid and e.deleted_at is null;
    if v_n >= v_cap then
      raise exception 'ENTRIES_LIMIT' using errcode = 'P0001';
    end if;
  end if;

  -- user_id 只取 auth.uid()，忽略 p_row 里的 user_id。
  insert into entry (
    user_id, space_id, category_id, title, question, key_points, content_md, tags,
    difficulty, source_type, source_ref_id, status
  ) values (
    v_uid, v_space, v_cat, p_row->>'title', p_row->>'question', v_points,
    p_row->>'content_md', v_tags, v_diff, v_source, v_ref, v_status
  )
  returning * into r;
  return r;
exception
  when invalid_text_representation or check_violation or not_null_violation
       or invalid_parameter_value or datatype_mismatch then
    raise exception 'VALIDATION_ERROR' using errcode = 'P0001';
end
$fn$;
revoke all on function entry_insert_capped(jsonb) from public, anon;
grant execute on function entry_insert_capped(jsonb) to authenticated, service_role;

-- ids 必须恰好是该空间全部未删除分类（无重复、无遗漏）。成功返回 true；错误抛 P0001，不返回 false。
drop function if exists category_reorder(uuid, uuid[]);
create or replace function category_reorder(p_space uuid, p_ids uuid[])
returns boolean
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_uid uuid := auth.uid();
  v_have uuid[];
  v_want uuid[];
begin
  if v_uid is null then
    raise exception 'UNAUTHORIZED' using errcode = 'P0001';
  end if;
  if p_space is null or p_ids is null then
    raise exception 'VALIDATION_ERROR' using errcode = 'P0001';
  end if;
  if exists (select 1 from unnest(p_ids) i where i is null)
     or cardinality(p_ids) <> (select count(distinct i) from unnest(p_ids) i) then
    raise exception 'VALIDATION_ERROR' using errcode = 'P0001';
  end if;

  perform 1 from space s
   where s.id = p_space and s.user_id = v_uid and s.deleted_at is null
   for update;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0001';
  end if;

  perform 1 from category c
   where c.space_id = p_space and c.user_id = v_uid and c.deleted_at is null
   order by c.id
   for update;

  select coalesce(array_agg(c.id order by c.id), '{}'::uuid[]) into v_have
    from category c
   where c.space_id = p_space and c.user_id = v_uid and c.deleted_at is null;
  select coalesce(array_agg(i order by i), '{}'::uuid[]) into v_want
    from unnest(p_ids) i;
  if v_have is distinct from v_want then
    raise exception 'VALIDATION_ERROR' using errcode = 'P0001';
  end if;

  update category c
     set sort = o.ord::int - 1
    from unnest(p_ids) with ordinality as o(id, ord)
   where c.id = o.id
     and c.user_id = v_uid
     and c.space_id = p_space
     and c.deleted_at is null;
  return true;
end
$fn$;
revoke all on function category_reorder(uuid, uuid[]) from public, anon;
grant execute on function category_reorder(uuid, uuid[]) to authenticated, service_role;

-- 同一事务软删空间下未删条目、未删分类、空间本身。系统空间不删（FORBIDDEN），且不碰其子行。
drop function if exists space_soft_delete(uuid);
create or replace function space_soft_delete(p_space uuid)
returns void
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_uid uuid := auth.uid();
  v_system boolean;
begin
  if v_uid is null then
    raise exception 'UNAUTHORIZED' using errcode = 'P0001';
  end if;
  if p_space is null then
    raise exception 'VALIDATION_ERROR' using errcode = 'P0001';
  end if;

  perform pg_advisory_xact_lock(hashtext('entry:' || v_uid::text));

  select s.is_system into v_system
    from space s
   where s.id = p_space and s.user_id = v_uid and s.deleted_at is null
   for update;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0001';
  end if;
  if v_system then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  update entry
     set deleted_at = now()
   where space_id = p_space and user_id = v_uid and deleted_at is null;
  update category
     set deleted_at = now()
   where space_id = p_space and user_id = v_uid and deleted_at is null;
  update space
     set deleted_at = now()
   where id = p_space and user_id = v_uid and deleted_at is null and not is_system;
end
$fn$;
revoke all on function space_soft_delete(uuid) from public, anon;
grant execute on function space_soft_delete(uuid) to authenticated, service_role;

-- 首次引导：按 p_spaces 建空间和分类，写 profile.target_roles 与 onboarded。
-- type=reading 的空间记为 is_system，其它类型一律不是（忽略请求体 is_system，避免自建不可删空间）。
-- 已引导：直接返回，不插空间（幂等）。调用方应传入要创建的空间（跳过时至少含读书空间）；
-- 首次传入空数组会把 onboarded 置 true 并返回空集合，与「已引导」的空返回无法从结果集区分。
drop function if exists onboarding_complete(role_key[], jsonb);
create or replace function onboarding_complete(p_roles role_key[], p_spaces jsonb)
returns setof space
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_uid uuid := auth.uid();
  s jsonb;
  sp space;
  i int := 0;
  v_type space_type;
  v_role role_key;
  v_system boolean;
  v_cats jsonb;
begin
  if v_uid is null then
    raise exception 'UNAUTHORIZED' using errcode = 'P0001';
  end if;

  perform 1 from profile
   where id = v_uid and not onboarded
   for update;
  if not found then
    if exists (select 1 from profile p where p.id = v_uid and p.onboarded) then
      return;
    end if;
    raise exception 'NOT_FOUND' using errcode = 'P0001';
  end if;

  if p_spaces is null or jsonb_typeof(p_spaces) <> 'array' then
    raise exception 'VALIDATION_ERROR' using errcode = 'P0001';
  end if;

  for s in select value from jsonb_array_elements(p_spaces) loop
    if s is null or jsonb_typeof(s) <> 'object' then
      raise exception 'VALIDATION_ERROR' using errcode = 'P0001';
    end if;
    v_type := (s->>'type')::space_type;
    if nullif(s->>'role_key', '') is null then
      v_role := null;
    else
      v_role := (s->>'role_key')::role_key;
    end if;
    v_system := v_type = 'reading';
    if v_system and exists (
      select 1 from space sp2
       where sp2.user_id = v_uid and sp2.is_system and sp2.deleted_at is null
    ) then
      raise exception 'VALIDATION_ERROR' using errcode = 'P0001';
    end if;

    v_cats := s->'categories';
    if v_cats is null or v_cats = 'null'::jsonb then
      v_cats := '[]'::jsonb;
    elsif jsonb_typeof(v_cats) <> 'array' then
      raise exception 'VALIDATION_ERROR' using errcode = 'P0001';
    end if;

    insert into space (user_id, name, type, role_key, is_system, sort)
    values (v_uid, s->>'name', v_type, v_role, v_system, i)
    returning * into sp;

    insert into category (space_id, user_id, name, sort)
    select sp.id, v_uid, c.value, (c.ord - 1)::int
      from jsonb_array_elements_text(v_cats) with ordinality as c(value, ord);

    i := i + 1;
    return next sp;
  end loop;

  update profile
     set onboarded = true,
         target_roles = coalesce(p_roles, '{}'::role_key[])
   where id = v_uid;
  return;
exception
  when unique_violation then
    raise exception 'CONFLICT_NAME_EXISTS' using errcode = 'P0001';
  when invalid_text_representation or check_violation or not_null_violation
       or invalid_parameter_value or datatype_mismatch then
    raise exception 'VALIDATION_ERROR' using errcode = 'P0001';
end
$fn$;
revoke all on function onboarding_complete(role_key[], jsonb) from public, anon;
grant execute on function onboarding_complete(role_key[], jsonb) to authenticated, service_role;

-- 把源分类下未删除条目改到目标分类（同一用户、同一未删除空间），再软删源分类。
-- 已软删条目保持原 category_id。返回迁走的条数（源分类没有未删条目时为 0，仍软删分类）。
drop function if exists category_delete_move(uuid, uuid);
create or replace function category_delete_move(p_category uuid, p_target uuid)
returns int
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_uid uuid := auth.uid();
  v_space uuid;
  v_target_space uuid;
  v_n int := 0;
begin
  if v_uid is null then
    raise exception 'UNAUTHORIZED' using errcode = 'P0001';
  end if;
  if p_category is null or p_target is null or p_category = p_target then
    raise exception 'VALIDATION_ERROR' using errcode = 'P0001';
  end if;

  perform pg_advisory_xact_lock(hashtext('entry:' || v_uid::text));

  -- 按 id 顺序锁两行，避免互相迁移时死锁。看不到的行留待下面判断。
  perform 1 from category c
   where c.id in (p_category, p_target)
     and c.user_id = v_uid
     and c.deleted_at is null
   order by c.id
   for update;

  select c.space_id into v_space
    from category c
   where c.id = p_category and c.user_id = v_uid and c.deleted_at is null;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0001';
  end if;

  select c.space_id into v_target_space
    from category c
   where c.id = p_target and c.user_id = v_uid and c.deleted_at is null;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0001';
  end if;
  if v_target_space is distinct from v_space then
    raise exception 'VALIDATION_ERROR' using errcode = 'P0001';
  end if;
  if not exists (
    select 1 from space s
     where s.id = v_space and s.user_id = v_uid and s.deleted_at is null
  ) then
    raise exception 'NOT_FOUND' using errcode = 'P0001';
  end if;

  update entry e
     set category_id = p_target
   where e.category_id = p_category
     and e.user_id = v_uid
     and e.space_id = v_space
     and e.deleted_at is null;
  get diagnostics v_n = row_count;

  update category c
     set deleted_at = now()
   where c.id = p_category and c.user_id = v_uid and c.deleted_at is null;
  return v_n;
end
$fn$;
revoke all on function category_delete_move(uuid, uuid) from public, anon;
grant execute on function category_delete_move(uuid, uuid) to authenticated, service_role;
