-- 任务: T53-01｜作者: opcs-后端开发｜日期: 2026-11-07
-- 目的: job_card 增加 j14_free_pending。本卡曾经 redact_status=failed，其后某次写入换成带快照的 ok 简历，
--       且 j14_free_regen_used 仍为 false 时置 true。免费重新生成用一条条件 UPDATE 把 used 置 true、pending 置 false。
--       不回填。已经从 failed 写成 ok 的旧行保持 false，不补发免费次数。不进 OpenAPI。
-- 回滚: supabase/migrations/down/0021_job_card_j14_free_pending.down.sql
-- 批准: 老板 2026-11-07 14:15 经总控PM。仅本地 Docker 测试库（laoji-testdb / local Supabase）。

alter table job_card
  add column if not exists j14_free_pending boolean not null default false;
