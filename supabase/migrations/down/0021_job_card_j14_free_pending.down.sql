-- 任务: T53-01 回滚｜作者: opcs-后端开发｜日期: 2026-11-07
-- 去掉 j14_free_pending。j14_free_regen_used 保持不动。可与 0021 来回执行。

alter table job_card drop column if exists j14_free_pending;
