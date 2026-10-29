-- 任务: T38-01（FIX-JC-DELETE）｜作者: opcs-架构师｜日期: 2026-10-29
-- 目的: 岗位卡软删（AC-09-39）要清空 jd_text，但 0002 的 jd_text 是 NOT NULL 且 check 50–20000，
--       SupabaseJobCardRepo.delete 写 null 时真库返回 23502、行未软删。
--       本文件只对已软删的行放宽：deleted_at 不为空时 jd_text 可为 null（或任意长度）；
--       未删除的行仍必须 not null 且 50–20000 字。
-- 回滚: supabase/migrations/down/0020_job_card_jd_text_soft_delete.down.sql
-- 批准: 老板 2026-10-29 17:10 批准，仅在本地 Docker 测试库（supabase 55322）与 laoji-testdb（54329/laoji_test）执行；生产不在范围。

alter table job_card alter column jd_text drop not null;

alter table job_card drop constraint if exists job_card_jd_text_check;
alter table job_card drop constraint if exists job_card_jd_text_soft_delete_chk;
alter table job_card add constraint job_card_jd_text_soft_delete_chk
  check (
    deleted_at is not null
    or (jd_text is not null and char_length(jd_text) between 50 and 20000)
  );
