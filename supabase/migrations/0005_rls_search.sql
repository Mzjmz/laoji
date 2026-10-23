-- 任务: BE-1｜作者: opcs-后端开发｜日期: 2026-10-23
-- 目的: 全表 RLS 与策略、search_entries 混合检索（schema v2.2 第 723–809 行原文）
-- 回滚: 前滚迁移 drop policy / drop function
-- ========== RLS ==========
alter table profile            enable row level security;
alter table otp_send_log       enable row level security;  -- 无策略：仅 service_role
alter table space              enable row level security;
alter table category           enable row level security;
alter table upload_file        enable row level security;
alter table entry              enable row level security;
alter table entry_embedding    enable row level security;
alter table ai_task            enable row level security;
alter table conversation       enable row level security;
alter table message            enable row level security;
-- 【二期】alter table interview_session  enable row level security;
-- 【二期】alter table interview_question enable row level security;
alter table job_card           enable row level security;
alter table ppt_template       enable row level security;
alter table ppt_project        enable row level security;
alter table export_job         enable row level security;
alter table quota_config       enable row level security;
alter table quota_usage        enable row level security;
alter table quota_reservation  enable row level security;  -- 仅本人可读，写入只走 service_role
alter table public_config      enable row level security;
alter table system_config      enable row level security;  -- 无策略：仅 service_role
alter table invite_whitelist   enable row level security;  -- 无策略：仅 service_role
alter table otp_verify_attempt enable row level security;  -- 无策略：仅 service_role
alter table llm_call_log       enable row level security;  -- 无策略：仅 service_role
-- 【附录 G-2】alter table cost_alert_log enable row level security;
alter table event              enable row level security;

create policy profile_self on profile for all to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

-- 用户自有数据：统一“本人可读写”
do $$
declare t text;
begin
  foreach t in array array['space','category','upload_file','entry','ai_task','conversation','message',
                           'job_card','ppt_project','export_job']  -- 【二期】加回 'interview_session','interview_question'
  loop
    execute format('create policy %I_owner on %I for all to authenticated
                    using (user_id = auth.uid()) with check (user_id = auth.uid())', t, t);
  end loop;
end $$;

-- 向量只读（写入由服务端 service_role 完成）
create policy entry_embedding_read on entry_embedding for select to authenticated using (user_id = auth.uid());
create policy ppt_template_read on ppt_template for select to authenticated using (is_active);
create policy quota_config_read on quota_config for select to authenticated using (user_id is null or user_id = auth.uid());
create policy quota_usage_read on quota_usage for select to authenticated using (user_id = auth.uid());
create policy quota_reservation_read on quota_reservation for select to authenticated using (user_id = auth.uid());
revoke insert, update, delete on quota_reservation from anon, authenticated;
create policy public_config_read on public_config for select to anon, authenticated using (true);
-- system_config / invite_whitelist / otp_verify_attempt 显式收回表权限，双重保险
revoke all on system_config, invite_whitelist, otp_verify_attempt from anon, authenticated;  -- 【附录 G-2】启用时加 cost_alert_log、user_daily_cost
-- 埋点：只允许插入本人或匿名事件，不可读
create policy event_insert on event for insert to anon, authenticated
  with check (user_id is null or user_id = auth.uid());

-- ========== 混合检索 RPC（以调用者身份执行，受 RLS 约束） ==========
create or replace function search_entries(
  p_query text, p_query_vec vector, p_model text, p_space_ids uuid[] default null,
  p_category_ids uuid[] default null, p_limit int default 20, p_offset int default 0)
returns table (entry_id uuid, kw_score real, vec_score real, score real)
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
     order by s desc limit 100)
  select coalesce(kw.id, vec.id), coalesce(kw.s,0)::real, coalesce(vec.s,0)::real,
         (0.4*coalesce(kw.s,0) + 0.6*coalesce(vec.s,0))::real as score
    from kw full outer join vec on kw.id = vec.id
   order by score desc limit p_limit offset p_offset;
$$;
-- 注：向量 ANN 精确命中部分 HNSW 索引需在查询中写 embedding::vector(N)；服务端按 model 选择具体 SQL 分支（见技术方案 §5.3）。
