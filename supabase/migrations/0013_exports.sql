-- 任务: BE-18｜作者: opcs-后端开发2｜日期: 2026-10-24
-- 目的: 知识库 Markdown zip 导出。0002 已建 export_job（job_status，file_key），
--       0006 已建私有桶 exports 与 storage_owner_read。本迁移不重建同名表和桶：
--       补 storage_path / started_at / finished_at；写入只走 service_role（owner 只读）；
--       quota_reserve 增加 export_daily（0003/0008 只允许 jobprep_daily、questions_daily）。
--       API 状态沿用 job_status：queued / generating / succeeded / failed
--       （OpenAPI ExportJob.status）。不把列改成 pending/ready/failed，以免和既有枚举冲突。
-- 回滚（前滚脚本）:
--   drop policy if exists export_job_select on export_job;
--   -- export_job_owner（0005，for all）需按 0005 原文建回
--   alter table export_job drop column if exists storage_path;
--   alter table export_job drop column if exists started_at;
--   alter table export_job drop column if exists finished_at;
--   -- quota_reserve / kind check 按 0008 原文建回

-- ========== 列（表已存在则只加缺失列） ==========
alter table export_job add column if not exists storage_path text;
alter table export_job add column if not exists started_at timestamptz;
alter table export_job add column if not exists finished_at timestamptz;

comment on column export_job.storage_path is
  '私有桶 exports 对象路径 {user_id}/{job_id}.zip。成功时与既有 file_key 写同一值';
comment on column export_job.started_at is 'after() 开始打包的时间；此前 status=queued';
comment on column export_job.finished_at is '进入 succeeded 或 failed 的时间';
comment on column export_job.status is
  'job_status：queued（受理）/ generating（打包中）/ succeeded（可下载）/ failed。不使用 pending/ready';

update export_job
   set storage_path = file_key
 where storage_path is null and file_key is not null;

-- ========== RLS：本人只读，不给 authenticated 写策略 ==========
drop policy if exists export_job_owner on export_job;
drop policy if exists export_job_select on export_job;
create policy export_job_select on export_job
  for select to authenticated
  using (user_id = auth.uid());

revoke insert, update, delete on table export_job from anon, authenticated;
grant select on table export_job to authenticated;

-- ========== 私有桶 exports（0006 已插入；这里保证可重复且 public=false） ==========
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('exports', 'exports', false, 104857600, array['application/zip'])
on conflict (id) do nothing;

update storage.buckets
   set public = false
 where id = 'exports' and public is distinct from false;

-- ========== export_daily 预留：放宽 kind，并让 quota_reserve 接受该 kind ==========
-- kind 的 check 在 0002 建表时内联且未命名（第 127 行）。0003、0008 都没有改这条约束。
-- Postgres 对单列内联 check 的默认名是 quota_reservation_kind_check。只删这一条，再按同名加回。
alter table quota_reservation drop constraint if exists quota_reservation_kind_check;
alter table quota_reservation
  add constraint quota_reservation_kind_check
  check (kind in ('jobprep_daily', 'questions_daily', 'export_daily'));

-- 签名与 0008 相同（4 个 IN；OUT 的 id、warn80 不属于身份）。判定仍是当日 settled+reserved >= limit 则返回空 id。
-- job_card 为空（导出没有岗位卡）；idem_key = export_daily:-:{task_id}，每次导出用新 task_id。
create or replace function quota_reserve(
  p_user uuid, p_kind text, p_job_card uuid, p_task text, out id uuid, out warn80 boolean)
language plpgsql security definer set search_path = public as $$
declare v_limit int; v_today date := (now() at time zone 'Asia/Shanghai')::date; v_cnt int; v_n int;
        v_idem text := p_kind || ':' || coalesce(p_job_card::text,'-') || ':' || p_task;
begin
  warn80 := false;
  if p_kind not in ('jobprep_daily','questions_daily','export_daily') then
    raise exception 'kind % does not reserve', p_kind;
  end if;
  perform pg_advisory_xact_lock(hashtext('quota:' || p_user::text));
  select r.id into id from quota_reservation r where r.idem_key = v_idem;
  if id is not null then return; end if;  -- 幂等重放：warn80=false（已提示过）
  select coalesce(
    (select default_value from quota_config where key=p_kind and user_id=p_user),
    (select default_value from quota_config where key=p_kind and user_id is null)) into v_limit;
  select count(*) into v_cnt from quota_reservation r
   where r.user_id=p_user and r.quota_date=v_today and r.kind=p_kind and r.status in ('reserved','settled');
  if v_cnt >= v_limit then id := null; return; end if;
  insert into quota_reservation(user_id, job_card_id, kind, task_id, idem_key, quota_date)
  values (p_user, p_job_card, p_kind, p_task, v_idem, v_today) returning quota_reservation.id into id;
  insert into quota_usage(user_id,date,key,reserved) values (p_user,v_today,p_kind,1)
  on conflict (user_id,date,key) do update set reserved = quota_usage.reserved + 1;
  v_n := v_cnt + 1;
  if v_limit is not null and v_n >= greatest(1, floor(v_limit * 0.8)::int) then
    insert into quota_warn_log(user_id,kind,quota_date) values (p_user,p_kind,v_today) on conflict do nothing;
    warn80 := found;
  end if;
end $$;

-- 0008 之后仍然有效的配额函数。quota_reserve、quota_regenerate 用 0008 的签名
-- （本文件只替换 quota_reserve 的函数体，IN 参数不变）。其余仍是 0003 的定义。
-- revoke / grant 都可重复执行。默认参数计入签名，OUT 参数不计入。
revoke all on function quota_reserve(uuid, text, uuid, text) from public, anon, authenticated;
grant execute on function quota_reserve(uuid, text, uuid, text) to service_role;

revoke all on function quota_regenerate(uuid, text) from public, anon, authenticated;
grant execute on function quota_regenerate(uuid, text) to service_role;

revoke all on function quota_finish(uuid, uuid, boolean, text) from public, anon, authenticated;
grant execute on function quota_finish(uuid, uuid, boolean, text) to service_role;

revoke all on function quota_settle(uuid, uuid) from public, anon, authenticated;
grant execute on function quota_settle(uuid, uuid) to service_role;

revoke all on function quota_release(uuid, uuid, text) from public, anon, authenticated;
grant execute on function quota_release(uuid, uuid, text) to service_role;

revoke all on function quota_step2_failed(uuid, uuid) from public, anon, authenticated;
grant execute on function quota_step2_failed(uuid, uuid) to service_role;

revoke all on function quota_retry_start(uuid) from public, anon, authenticated;
grant execute on function quota_retry_start(uuid) to service_role;

revoke all on function quota_release_expired() from public, anon, authenticated;
grant execute on function quota_release_expired() to service_role;

revoke all on function quota_day_end(date) from public, anon, authenticated;
grant execute on function quota_day_end(date) to service_role;

revoke all on function quota_release_card() from public, anon, authenticated;
grant execute on function quota_release_card() to service_role;
