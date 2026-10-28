-- 任务: MIG-0019 回滚｜日期: 2026-10-28
-- 与 0019_bridge_job.sql 成对。只写不执行。先删函数再删表（函数返回值依赖 bridge_job）。
-- 不在生产执行。执行前由架构师再向老板确认一次。

drop function if exists bridge_purge();
drop function if exists bridge_complete(uuid, text, boolean, jsonb, text);
drop function if exists bridge_claim(text, int, int);
drop table if exists bridge_job;
