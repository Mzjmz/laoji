-- L1-0011 冒烟：search_entries_with_total 的 total、分页、与旧版一致、只看本人、anon 无权。
\set ON_ERROR_STOP 1

do $$ declare f oid; begin
  f := 'search_entries_with_total(text, vector, text, uuid[], uuid[], int, int)'::regprocedure;
  if (select prosecdef from pg_proc where oid = f) then raise exception 'ASSERT 应为 security invoker'; end if;
  if has_function_privilege('anon', f, 'execute') then raise exception 'ASSERT anon 不应执行'; end if;
  if not has_function_privilege('authenticated', f, 'execute') then raise exception 'ASSERT authenticated 应可执行'; end if;
  perform 'search_entries(text, vector, text, uuid[], uuid[], int, int)'::regprocedure;  -- 旧版仍在
end $$;

insert into auth.users (id, email) values
  ('a1200011-0011-0011-0011-000000000001', 'a12@x.com'),
  ('b1200011-0011-0011-0011-000000000002', 'b12@x.com');
insert into profile (id, email, agreed_terms_version, agreed_at) values
  ('a1200011-0011-0011-0011-000000000001', 'a12@x.com', 'v1', now()),
  ('b1200011-0011-0011-0011-000000000002', 'b12@x.com', 'v1', now());
insert into space (id, user_id, name, type, is_system) values
  ('a1200011-0011-0011-0011-000000000011', 'a1200011-0011-0011-0011-000000000001', '甲空间', 'custom', false),
  ('b1200011-0011-0011-0011-000000000021', 'b1200011-0011-0011-0011-000000000002', '乙空间', 'custom', false);
insert into category (id, space_id, user_id, name, sort) values
  ('a1200011-0011-0011-0011-000000000111', 'a1200011-0011-0011-0011-000000000011', 'a1200011-0011-0011-0011-000000000001', '甲', 0),
  ('b1200011-0011-0011-0011-000000000211', 'b1200011-0011-0011-0011-000000000021', 'b1200011-0011-0011-0011-000000000002', '乙', 0);
-- 状态默认是 draft，搜索只看 active。A：5 条命中 + 1 条不命中 + 1 条已删命中；B：2 条命中
insert into entry (user_id, space_id, category_id, title, deleted_at, status)
select 'a1200011-0011-0011-0011-000000000001', 'a1200011-0011-0011-0011-000000000011', 'a1200011-0011-0011-0011-000000000111', t, d, 'active'
  from (values ('苹果笔记一', null::timestamptz), ('苹果笔记二', null), ('苹果笔记三', null), ('苹果笔记四', null),
               ('苹果笔记五', null), ('香蕉', null), ('苹果已删', now())) v(t, d);
insert into entry (user_id, space_id, category_id, title, status)
select 'b1200011-0011-0011-0011-000000000002', 'b1200011-0011-0011-0011-000000000021', 'b1200011-0011-0011-0011-000000000211', t, 'active'
  from (values ('苹果他人一'), ('苹果他人二')) v(t);

set role authenticated;
do $$ declare n int; t bigint; ids uuid[]; ids2 uuid[]; old_ids uuid[]; begin
  perform set_config('request.jwt.claim.sub', 'a1200011-0011-0011-0011-000000000001', true);
  select count(*), max(total) into n, t from search_entries_with_total('苹果', null, 'x', null, null, 2, 0);
  if n <> 2 or t <> 5 then raise exception 'ASSERT 第一页 2 条、total=5，实际 % / %', n, t; end if;
  select count(*), max(total) into n, t from search_entries_with_total('苹果', null, 'x', null, null, 2, 4);
  if n <> 1 or t <> 5 then raise exception 'ASSERT 末页 1 条、total=5，实际 % / %', n, t; end if;
  select count(*) into n from search_entries_with_total('苹果', null, 'x', null, null, 2, 10);
  if n <> 0 then raise exception 'ASSERT 越界页应为空'; end if;
  -- 各页拼起来不重不漏
  select array_agg(entry_id order by entry_id) into ids from (
    select entry_id from search_entries_with_total('苹果', null, 'x', null, null, 2, 0)
    union all select entry_id from search_entries_with_total('苹果', null, 'x', null, null, 2, 2)
    union all select entry_id from search_entries_with_total('苹果', null, 'x', null, null, 2, 4)) s;
  select array_agg(entry_id order by entry_id) into ids2 from search_entries_with_total('苹果', null, 'x', null, null, 100, 0);
  if ids is distinct from ids2 or cardinality(ids) <> 5 then raise exception 'ASSERT 分页拼接应为同一 5 条'; end if;
  -- 与旧版命中集合一致
  select array_agg(entry_id order by entry_id) into old_ids from search_entries('苹果', null, 'x', null, null, 100, 0);
  if old_ids is distinct from ids2 then raise exception 'ASSERT 与 search_entries 命中不一致'; end if;
  select count(*) into n from search_entries_with_total('不存在的词', null, 'x', null, null, 20, 0);
  if n <> 0 then raise exception 'ASSERT 无命中应返回 0 行'; end if;

  perform set_config('request.jwt.claim.sub', 'b1200011-0011-0011-0011-000000000002', true);
  select max(total) into t from search_entries_with_total('苹果', null, 'x', null, null, 20, 0);
  if t <> 2 then raise exception 'ASSERT B 只应看到自己的 2 条，实际 %', t; end if;
end $$;
reset role;

set role anon;
do $$ begin
  begin
    perform search_entries_with_total('苹果', null, 'x', null, null, 20, 0);
    raise exception 'ASSERT anon 不应能调用';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
