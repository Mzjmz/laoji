-- 任务: T81-06｜作者: opcs-后端开发｜日期: 2026-11-09
-- 目的: bridge_job.kind 增加 qa 与 chat。只替换检查约束。不改 0019，不改行，不新增表或函数。
-- 回滚: 再 drop constraint if exists bridge_job_kind_check，并加回
--       check (kind in ('jobprep', 'ppt', 'organize'))。不附 down 文件。
-- 批准: 老板 2026-11-07 15:35 经总控PM。仅本地 laoji-testdb（54329）与 supabase_db_laoji（55322）。

alter table public.bridge_job drop constraint if exists bridge_job_kind_check;
alter table public.bridge_job
  add constraint bridge_job_kind_check
  check (kind in ('jobprep', 'ppt', 'organize', 'qa', 'chat'));
