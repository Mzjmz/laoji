-- 任务: C-17-BE 回滚｜作者: opcs-后端开发｜日期: 2026-11-10
-- 去掉停止函数、意图表、client_key 与 qa_hold。不改 bridge_job.idempotency_key。
-- 本任务只提交仓库文件，不在任何库执行。

drop function if exists public.chat_enqueue_job(text, text, jsonb);
drop function if exists public.chat_stop(uuid, uuid);
drop function if exists public.chat_begin_user_message(uuid, uuid, text, uuid, text, int, date);
drop function if exists public.chat_qa_finish(uuid, uuid, boolean, int);
drop table if exists public.chat_stop_intent;
drop index if exists public.message_user_client_key_uq;
alter table public.message drop column if exists qa_hold_date;
alter table public.message drop column if exists qa_hold;
alter table public.message drop column if exists client_key;
