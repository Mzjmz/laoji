-- 任务: T38-01 回滚｜作者: opcs-架构师｜日期: 2026-10-29
-- 恢复 0002 的 jd_text not null + check 50–20000。
-- 已软删且 jd_text 已清空的行先填 50 个占位字符（这些行的 JD 本已删除，不恢复原文），否则 not null / check 会失败。
-- 可与 0020 来回执行。

update job_card
   set jd_text = repeat('-', 50)
 where deleted_at is not null
   and (jd_text is null or char_length(jd_text) not between 50 and 20000);

alter table job_card drop constraint if exists job_card_jd_text_soft_delete_chk;
alter table job_card drop constraint if exists job_card_jd_text_check;
alter table job_card add constraint job_card_jd_text_check
  check (char_length(jd_text) between 50 and 20000);
alter table job_card alter column jd_text set not null;
