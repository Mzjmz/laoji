-- 任务: BE-1 / TR-OPS-01｜作者: opcs-后端开发｜日期: 2026-10-23
-- 目的: TR-OPS-01：pg_cron 每 5 分钟执行 quota_release_expired()（仅 Supabase，本地跳过）
-- 回滚: select cron.unschedule('quota_release_expired');
-- TR-OPS-01（技术评审 2026-10-23）：配额预留释放改为 Supabase pg_cron 库内每 5 分钟执行。
-- 单独迁移文件：本地 PGlite 测试不支持 pg_cron，schema.sql 不含本段。在 staging/prod 的 Supabase 上执行。
create extension if not exists pg_cron;
select cron.unschedule(jobid) from cron.job where jobname = 'quota_release_expired';
select cron.schedule('quota_release_expired', '*/5 * * * *', $$select quota_release_expired();$$);
-- 回滚：select cron.unschedule('quota_release_expired');
