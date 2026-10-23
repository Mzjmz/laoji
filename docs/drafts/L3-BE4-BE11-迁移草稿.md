# L3（BE-4 / BE-11）迁移草稿 —— 交 L1 编号落迁移（本线不写 migrations/）

作者：opcs-后端开发3，2026-10-23。均为 `security invoker`（受 RLS），`set search_path = public`。

```sql
-- 1) 条目上限种子（PRD v2.7.4；读不到 = 不限制）
insert into system_config (key, value) values ('entries_max', '10000') on conflict (key) do nothing;

-- 2) 带上限的原子插入：用户级事务锁，count 与 insert 同事务；超限返回 null
create or replace function entry_insert_capped(p_row jsonb, p_max int) returns entry
language plpgsql security invoker set search_path = public as $$
declare r entry;
begin
  perform pg_advisory_xact_lock(hashtext('entry:' || auth.uid()::text));
  if (select count(*) from entry where user_id = auth.uid() and deleted_at is null) >= p_max then
    return null;
  end if;
  insert into entry (user_id, space_id, category_id, title, question, key_points, content_md, tags,
                     difficulty, source_type, source_ref_id, status)
  select auth.uid(), x.space_id, x.category_id, x.title, x.question, coalesce(p_row->'key_points','[]'::jsonb),
         x.content_md, coalesce(x.tags,'{}'), x.difficulty, coalesce(x.source_type,'manual'), x.source_ref_id,
         coalesce(x.status,'draft')
  from jsonb_populate_record(null::entry, p_row) x
  returning * into r;
  return r;
end $$;

-- 3) 分类排序原子保存：ids 必须恰好是该空间全部未删除分类
create or replace function category_reorder(p_space uuid, p_ids uuid[]) returns boolean
language plpgsql security invoker set search_path = public as $$
begin
  if (select array_agg(id order by id) from category where space_id = p_space and user_id = auth.uid() and deleted_at is null)
     is distinct from (select array_agg(i order by i) from unnest(p_ids) i)
     or cardinality(p_ids) <> (select count(distinct i) from unnest(p_ids) i) then
    return false;
  end if;
  update category c set sort = o.ord - 1
    from unnest(p_ids) with ordinality o(id, ord)
   where c.id = o.id and c.user_id = auth.uid();
  return true;
end $$;

-- 4) 空间软删除（空间 + 分类 + 条目同事务）；系统空间不删
create or replace function space_soft_delete(p_space uuid) returns void
language plpgsql security invoker set search_path = public as $$
begin
  update entry    set deleted_at = now() where space_id = p_space and user_id = auth.uid() and deleted_at is null;
  update category set deleted_at = now() where space_id = p_space and user_id = auth.uid() and deleted_at is null;
  update space    set deleted_at = now() where id = p_space and user_id = auth.uid() and not is_system and deleted_at is null;
end $$;

-- 5) 首次引导原子落库；已引导返回空集合（API 409）
create or replace function onboarding_complete(p_roles role_key[], p_spaces jsonb) returns setof space
language plpgsql security invoker set search_path = public as $$
declare s jsonb; sp space; i int := 0; j int;
begin
  perform 1 from profile where id = auth.uid() and not onboarded for update;
  if not found then return; end if;
  for s in select * from jsonb_array_elements(p_spaces) loop
    insert into space (user_id, name, type, role_key, is_system, sort)
    values (auth.uid(), s->>'name', (s->>'type')::space_type, (s->>'role_key')::role_key, (s->>'is_system')::boolean, i)
    returning * into sp;
    j := 0;
    insert into category (space_id, user_id, name, sort)
    select sp.id, auth.uid(), c.value, c.ord - 1
      from jsonb_array_elements_text(s->'categories') with ordinality c(value, ord);
    i := i + 1;
    return next sp;
  end loop;
  update profile set onboarded = true, target_roles = p_roles where id = auth.uid();
end $$;
```

回滚（前滚脚本）：`drop function if exists entry_insert_capped(jsonb,int), category_reorder(uuid,uuid[]), space_soft_delete(uuid), onboarding_complete(role_key[],jsonb); delete from system_config where key='entries_max';`
