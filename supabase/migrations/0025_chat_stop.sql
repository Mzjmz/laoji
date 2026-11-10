-- 任务: C-17-BE｜作者: opcs-后端开发｜日期: 2026-11-10
-- 目的: 按 client_key 停止问答。message.client_key 唯一 (user_id, client_key)；
--       chat_stop_intent；chat_qa_finish / chat_begin_user_message / chat_stop / chat_enqueue_job。
--       bridge_job.idempotency_key 仍是用户消息 id，不是 client_key。qa_daily 不走 quota_reserve。
-- 回滚: supabase/migrations/down/0025_chat_stop.down.sql
-- 本任务只提交仓库文件，不在任何库执行。

alter table message add column client_key uuid;
alter table message add column qa_hold text not null default 'none'
  check (qa_hold in ('none', 'held', 'released', 'settled'));
alter table message add column qa_hold_date date;
create unique index message_user_client_key_uq on message (user_id, client_key);

create table chat_stop_intent (
  user_id uuid not null references auth.users(id) on delete cascade,
  client_key uuid not null,
  created_at timestamptz not null default now(),
  primary key (user_id, client_key)
);
alter table chat_stop_intent enable row level security;
revoke all on table chat_stop_intent from public, anon, authenticated;
grant all on table chat_stop_intent to service_role;

-- 同一 (user, client_key) 的开始、停止、入队串行。hashtext 为 int4，单参数咨询锁。
create or replace function chat_qa_finish(p_message uuid, p_user uuid, p_commit boolean, p_limit int)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v message%rowtype;
  v_used int := 0;
  v_reserved int := 0;
  v_warn boolean := false;
  n int := 0;
begin
  select * into v from message where id = p_message and user_id = p_user for update;
  if not found or v.qa_hold <> 'held' then
    if found and v.qa_hold_date is not null then
      select used, reserved into v_used, v_reserved from quota_usage
      where user_id = p_user and date = v.qa_hold_date and key = 'qa_daily';
    end if;
    return jsonb_build_object(
      'applied', false,
      'remaining', greatest(0, coalesce(p_limit, 0) - coalesce(v_used, 0) - coalesce(v_reserved, 0)),
      'warn80', false);
  end if;
  if v.qa_hold_date is not null then
    update quota_usage set
      used = used + case when p_commit then 1 else 0 end,
      reserved = greatest(reserved - 1, 0)
    where user_id = p_user and date = v.qa_hold_date and key = 'qa_daily'
    returning used, reserved into v_used, v_reserved;
  end if;
  update message set qa_hold = case when p_commit then 'settled' else 'released' end where id = v.id;
  if p_commit and p_limit > 0 and v_used >= greatest(1, (p_limit * 8) / 10) then
    insert into quota_warn_log(user_id, kind, quota_date)
    values (p_user, 'qa_daily', v.qa_hold_date) on conflict do nothing;
    get diagnostics n = row_count;
    v_warn := n > 0;
  end if;
  return jsonb_build_object(
    'applied', true,
    'remaining', greatest(0, coalesce(p_limit, 0) - coalesce(v_used, 0) - coalesce(v_reserved, 0)),
    'warn80', v_warn);
end $$;

create or replace function chat_begin_user_message(
  p_user uuid, p_conversation uuid, p_content text, p_client_key uuid,
  p_title text, p_limit int, p_date date)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_msg message%rowtype;
  v_used int := 0;
begin
  perform pg_advisory_xact_lock(hashtext('stop:' || p_user::text || ':' || p_client_key::text));
  if not exists (
    select 1 from conversation
    where id = p_conversation and user_id = p_user and deleted_at is null
  ) then
    raise exception 'db error 42501' using errcode = '42501';
  end if;
  select * into v_msg from message
  where user_id = p_user and client_key = p_client_key for update;
  if found then
    select used into v_used from quota_usage
    where user_id = p_user and date = p_date and key = 'qa_daily';
    return jsonb_build_object(
      'created', false, 'stopped', false, 'quota_exceeded', false,
      'used', coalesce(v_used, 0), 'message', to_jsonb(v_msg));
  end if;
  if exists (select 1 from chat_stop_intent where user_id = p_user and client_key = p_client_key) then
    insert into message (
      conversation_id, user_id, role, content, citations, no_kb_hit,
      card_type, card_payload, feedback, model, tokens_in, tokens_out,
      status, client_key, qa_hold, qa_hold_date)
    values (
      p_conversation, p_user, 'user', p_content, '[]'::jsonb, false,
      null, null, null, null, 0, 0,
      'failed', p_client_key, 'none', null)
    returning * into v_msg;
    update conversation set title = case
      when (title is null or btrim(title) = '') and coalesce(p_title, '') <> '' then p_title
      else title end
    where id = p_conversation and user_id = p_user and deleted_at is null;
    return jsonb_build_object(
      'created', true, 'stopped', true, 'quota_exceeded', false,
      'used', 0, 'message', to_jsonb(v_msg));
  end if;
  if coalesce(p_limit, 0) <= 0 then
    return jsonb_build_object(
      'created', false, 'stopped', false, 'quota_exceeded', true,
      'used', 0, 'message', null);
  end if;
  v_used := null;
  insert into quota_usage (user_id, date, key, used, reserved)
  values (p_user, p_date, 'qa_daily', 0, 1)
  on conflict (user_id, date, key) do update
    set reserved = quota_usage.reserved + 1
    where quota_usage.used + quota_usage.reserved < p_limit
  returning used into v_used;
  if not found then
    select used into v_used from quota_usage
    where user_id = p_user and date = p_date and key = 'qa_daily';
    return jsonb_build_object(
      'created', false, 'stopped', false, 'quota_exceeded', true,
      'used', coalesce(v_used, 0), 'message', null);
  end if;
  insert into message (
    conversation_id, user_id, role, content, citations, no_kb_hit,
    card_type, card_payload, feedback, model, tokens_in, tokens_out,
    status, client_key, qa_hold, qa_hold_date)
  values (
    p_conversation, p_user, 'user', p_content, '[]'::jsonb, false,
    null, null, null, null, 0, 0,
    'ok', p_client_key, 'held', p_date)
  returning * into v_msg;
  update conversation set title = case
    when (title is null or btrim(title) = '') and coalesce(p_title, '') <> '' then p_title
    else title end
  where id = p_conversation and user_id = p_user and deleted_at is null;
  return jsonb_build_object(
    'created', true, 'stopped', false, 'quota_exceeded', false,
    'used', v_used, 'message', to_jsonb(v_msg));
end $$;

create or replace function chat_stop(p_user uuid, p_client_key uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_msg message%rowtype;
  v_job bridge_job%rowtype;
  n int := 0;
begin
  perform pg_advisory_xact_lock(hashtext('stop:' || p_user::text || ':' || p_client_key::text));
  select * into v_msg from message
  where user_id = p_user and client_key = p_client_key for update;
  if not found then
    insert into chat_stop_intent(user_id, client_key) values (p_user, p_client_key)
    on conflict do nothing;
    return jsonb_build_object('status', 'cancelled', 'message_id', null);
  end if;
  select * into v_job from bridge_job where idempotency_key = v_msg.id::text for update;
  if found and v_job.status in ('queued', 'running') then
    update bridge_job set status = 'cancelled', claimed_by = null, claim_expires_at = null
    where id = v_job.id and status in ('queued', 'running');
    get diagnostics n = row_count;
    if n = 0 then
      select * into v_job from bridge_job where id = v_job.id;
      return jsonb_build_object('status', v_job.status, 'message_id', v_msg.id);
    end if;
    perform chat_qa_finish(v_msg.id, p_user, false, 0);
    update message set status = 'failed' where id = v_msg.id;
    return jsonb_build_object('status', 'cancelled', 'message_id', v_msg.id);
  end if;
  if found then
    return jsonb_build_object('status', v_job.status, 'message_id', v_msg.id);
  end if;
  if v_msg.qa_hold = 'settled' then
    return jsonb_build_object('status', 'succeeded', 'message_id', v_msg.id);
  end if;
  if v_msg.qa_hold = 'released' and v_msg.status = 'ok' then
    return jsonb_build_object('status', 'failed', 'message_id', v_msg.id);
  end if;
  insert into chat_stop_intent(user_id, client_key) values (p_user, p_client_key)
  on conflict do nothing;
  if v_msg.status = 'failed' and v_msg.qa_hold <> 'held' then
    return jsonb_build_object('status', 'cancelled', 'message_id', v_msg.id);
  end if;
  perform chat_qa_finish(v_msg.id, p_user, false, 0);
  update message set status = 'failed' where id = v_msg.id;
  return jsonb_build_object('status', 'cancelled', 'message_id', v_msg.id);
end $$;

-- 消息已插入、任务尚未入队时，停止只留下 intent。入队在同一把锁里再查一次。
create or replace function chat_enqueue_job(p_idempotency_key text, p_kind text, p_payload jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_msg message%rowtype;
  v_job bridge_job%rowtype;
  v_uuid uuid;
begin
  if p_kind not in ('qa', 'chat')
     or p_idempotency_key !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return jsonb_build_object('created', false, 'stopped', false, 'fallback', true, 'job', null);
  end if;
  v_uuid := p_idempotency_key::uuid;
  select * into v_msg from message where id = v_uuid;
  if not found then
    return jsonb_build_object('created', false, 'stopped', false, 'fallback', true, 'job', null);
  end if;
  if v_msg.client_key is not null then
    perform pg_advisory_xact_lock(hashtext('stop:' || v_msg.user_id::text || ':' || v_msg.client_key::text));
  end if;
  select * into v_msg from message where id = v_uuid for update;
  select * into v_job from bridge_job where idempotency_key = p_idempotency_key for update;
  if found then
    return jsonb_build_object('created', false, 'stopped', false, 'fallback', false, 'job', to_jsonb(v_job));
  end if;
  if v_msg.client_key is not null
     and exists (
       select 1 from chat_stop_intent
       where user_id = v_msg.user_id and client_key = v_msg.client_key
     ) then
    perform chat_qa_finish(v_msg.id, v_msg.user_id, false, 0);
    update message set status = 'failed' where id = v_msg.id and status <> 'failed';
    return jsonb_build_object('created', false, 'stopped', true, 'fallback', false, 'job', null);
  end if;
  if v_msg.status = 'failed' or v_msg.qa_hold in ('released', 'settled') then
    return jsonb_build_object(
      'created', false,
      'stopped', v_msg.status = 'failed' or v_msg.qa_hold = 'released',
      'fallback', false,
      'job', null);
  end if;
  insert into bridge_job (idempotency_key, kind, payload_redacted, status)
  values (p_idempotency_key, p_kind, p_payload, 'queued')
  returning * into v_job;
  return jsonb_build_object('created', true, 'stopped', false, 'fallback', false, 'job', to_jsonb(v_job));
end $$;

revoke all on function chat_qa_finish(uuid, uuid, boolean, int) from public, anon, authenticated;
grant execute on function chat_qa_finish(uuid, uuid, boolean, int) to service_role;
revoke all on function chat_begin_user_message(uuid, uuid, text, uuid, text, int, date) from public, anon, authenticated;
grant execute on function chat_begin_user_message(uuid, uuid, text, uuid, text, int, date) to service_role;
revoke all on function chat_stop(uuid, uuid) from public, anon, authenticated;
grant execute on function chat_stop(uuid, uuid) to service_role;
revoke all on function chat_enqueue_job(text, text, jsonb) from public, anon, authenticated;
grant execute on function chat_enqueue_job(text, text, jsonb) to service_role;
