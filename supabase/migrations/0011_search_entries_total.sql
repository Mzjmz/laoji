-- 目的: 新增 search_entries_with_total()，与 0005 的 search_entries 同参同排序，多返回 total（分页前命中总数）
-- 回滚: 前滚迁移 drop function if exists search_entries_with_total(text, vector, text, uuid[], uuid[], int, int)
-- 0011 L1（opcs-后端开发，2026-10-23）。0005 的 search_entries 保留不动。可重复执行。
-- 返回类型和旧版不同，不能同名重载，所以用新名字。security invoker：靠 entry 的 RLS 只看到本人数据。

create or replace function search_entries_with_total(
  p_query text, p_query_vec vector, p_model text, p_space_ids uuid[] default null,
  p_category_ids uuid[] default null, p_limit int default 20, p_offset int default 0)
returns table (entry_id uuid, kw_score real, vec_score real, score real, total bigint)
language sql stable security invoker set search_path = public as $$
  with kw as (
    select e.id, similarity(e.search_text, p_query) as s
      from entry e
     where e.deleted_at is null and e.status = 'active'
       and (p_space_ids is null or e.space_id = any(p_space_ids))
       and (p_category_ids is null or e.category_id = any(p_category_ids))
       and (e.search_text ilike '%' || p_query || '%' or e.search_text % p_query or p_query = any(e.tags))
     order by s desc limit 100),
  vec as (
    select ee.entry_id as id, max(1 - (ee.embedding <=> p_query_vec)) as s
      from entry_embedding ee join entry e on e.id = ee.entry_id
     where p_query_vec is not null and ee.model = p_model
       and e.deleted_at is null and e.status = 'active'
       and (p_space_ids is null or e.space_id = any(p_space_ids))
       and (p_category_ids is null or e.category_id = any(p_category_ids))
     group by ee.entry_id
     order by s desc limit 100),
  merged as (
    select coalesce(kw.id, vec.id) as id, coalesce(kw.s,0)::real as ks, coalesce(vec.s,0)::real as vs,
           (0.4*coalesce(kw.s,0) + 0.6*coalesce(vec.s,0))::real as score
      from kw full outer join vec on kw.id = vec.id)
  select id, ks, vs, score, count(*) over () as total
    from merged
   order by score desc, id limit p_limit offset p_offset;
$$;

revoke execute on function search_entries_with_total(text, vector, text, uuid[], uuid[], int, int) from public, anon;
grant execute on function search_entries_with_total(text, vector, text, uuid[], uuid[], int, int) to authenticated, service_role;
