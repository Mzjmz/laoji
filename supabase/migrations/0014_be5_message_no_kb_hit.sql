-- 任务: BE-5｜日期: 2026-10-24
-- 目的: message 增加 no_kb_hit，对齐 openapi Message。cite_invalid 时为 true，GET 会话可回放。
-- 回滚: alter table message drop column if exists no_kb_hit;

alter table message add column if not exists no_kb_hit boolean not null default false;
