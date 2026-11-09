-- 任务: T82-05 回滚｜作者: opcs-后端开发｜日期: 2026-11-09
-- 去掉审计触发器、函数和 config_audit_log。不改三张配置表的行。可与 0024 来回执行。
-- 迁移只应用到本地 54329 和 55322；staging 和生产的远端执行要等老板审批后再做。

drop trigger if exists config_audit_system_config on public.system_config;
drop trigger if exists config_audit_public_config on public.public_config;
drop trigger if exists config_audit_quota_config on public.quota_config;
drop function if exists public.config_audit_write();
drop table if exists public.config_audit_log;
