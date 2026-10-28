-- 任务: Q27-10 回滚｜作者: opcs-后端开发｜日期: 2026-10-28
-- 去掉 job_card_redact_status_chk，再删 redact_fail_reason 与 redact_status。
-- j14_free_regen_used 保持不动。可与 0017 来回执行。

alter table job_card drop constraint if exists job_card_redact_status_chk;
alter table job_card drop column if exists redact_fail_reason;
alter table job_card drop column if exists redact_status;
