-- 任务: T82-05｜作者: opcs-后端开发｜日期: 2026-11-09
-- 目的: 三张配置表每次修改写审计。只追加，永久保留。期限待老板在《上线门禁卡点表-1109》L7 决定。不新增应用写配置接口。
-- 回滚: supabase/migrations/down/0024_config_audit.down.sql
-- 批准: 老板 2026-11-07 15:35 经总控PM。迁移只应用到本地 54329 和 55322；staging 和生产的远端执行要等老板审批后再做。

create table public.config_audit_log (
  id         bigserial primary key,
  table_name text not null check (table_name in ('system_config', 'public_config', 'quota_config')),
  op         text not null check (op in ('INSERT', 'UPDATE', 'DELETE')),
  row_key    text not null,
  user_id    uuid,
  old_value  jsonb,
  new_value  jsonb,
  db_role    text not null default current_user,
  actor_uid  uuid default auth.uid(),
  changed_at timestamptz not null default now()
);

create index config_audit_log_table_changed_idx
  on public.config_audit_log (table_name, changed_at desc);

alter table public.config_audit_log enable row level security;

revoke all on table public.config_audit_log from public, anon, authenticated;
revoke update, delete, truncate on table public.config_audit_log from service_role;
grant select on table public.config_audit_log to service_role;

create or replace function public.config_audit_write()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_old jsonb;
  v_new jsonb;
  v_row jsonb;
  v_key text;
  v_uid text;
  v_user uuid;
  v_row_key text;
  v_role text;
  v_claims text;
begin
  if tg_op = 'INSERT' then
    v_old := null;
    v_new := to_jsonb(new);
  elsif tg_op = 'DELETE' then
    v_old := to_jsonb(old);
    v_new := null;
  else
    v_old := to_jsonb(old);
    v_new := to_jsonb(new);
  end if;

  v_row := coalesce(v_new, v_old);
  v_key := v_row ->> 'key';
  if v_key is null or v_key = '' then
    raise exception 'config audit row has no key';
  end if;

  v_user := null;
  v_row_key := v_key;
  if tg_table_name = 'quota_config' then
    v_uid := nullif(v_row ->> 'user_id', '');
    if v_uid is not null then
      v_user := v_uid::uuid;
      v_row_key := v_key || ':' || v_uid;
    end if;
  end if;

  v_role := nullif(current_setting('request.jwt.claim.role', true), '');
  if v_role is null then
    v_claims := current_setting('request.jwt.claims', true);
    if coalesce(v_claims, '') <> '' and left(btrim(v_claims), 1) = '{' then
      begin
        v_role := nullif(v_claims::jsonb ->> 'role', '');
      exception
        when others then
          v_role := null;
      end;
    end if;
  end if;
  v_role := coalesce(nullif(v_role, ''), session_user);

  insert into public.config_audit_log (
    table_name, op, row_key, user_id, old_value, new_value, db_role
  ) values (
    tg_table_name, tg_op, v_row_key, v_user, v_old, v_new, v_role
  );
  return null;
end;
$$;

revoke all on function public.config_audit_write() from public, anon, authenticated;

create trigger config_audit_system_config
  after insert or update or delete on public.system_config
  for each row execute function public.config_audit_write();

create trigger config_audit_public_config
  after insert or update or delete on public.public_config
  for each row execute function public.config_audit_write();

create trigger config_audit_quota_config
  after insert or update or delete on public.quota_config
  for each row execute function public.config_audit_write();
