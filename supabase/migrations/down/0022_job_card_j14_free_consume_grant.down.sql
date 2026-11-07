-- 任务: T70-03 回滚｜作者: opcs-后端开发｜日期: 2026-11-07
-- 把 job_card 的表级 INSERT、UPDATE 还给 anon 与 authenticated。
-- 不改 j14_free_regen_used，不删列，不碰行。可与 0022 来回执行。

revoke insert, update on table public.job_card from public, anon, authenticated;
grant insert, update on table public.job_card to anon, authenticated;
