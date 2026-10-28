-- 任务: Q27-10｜作者: opcs-后端开发｜日期: 2026-10-28
-- 目的: job_card 增加卡级 redact_status 与 redact_fail_reason。
--       redact_status 只允许 ok / failed，或 null。没有 pending：文件仍 pending 时建卡返回 409。
--       J14 免费重新生成仍用已有列 j14_free_regen_used，本文件不改那一列。
-- 回滚: supabase/migrations/down/0017_job_card_redact_status.down.sql
-- 批准: 2026-10-28。只加这两列和下面这一个 check。不在本任务对任何库执行。

alter table job_card add column if not exists redact_status text;
alter table job_card add column if not exists redact_fail_reason text;

alter table job_card drop constraint if exists job_card_redact_status_chk;
alter table job_card add constraint job_card_redact_status_chk
  check (redact_status in ('ok', 'failed'));
