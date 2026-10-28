-- MIG-0019 bridge_job。只写不执行。仅本地库与测试库。生产清单不含本文件。
-- 回滚: supabase/migrations/down/0019_bridge_job.down.sql
-- 执行前架构师再向老板确认一次。不建策略。仅 service_role。

create table bridge_job (
  id uuid primary key default gen_random_uuid(),
  idempotency_key text not null unique,
  kind text not null check (kind in ('jobprep', 'ppt', 'organize')),
  status text not null default 'queued' check (status in ('queued', 'running', 'succeeded', 'failed', 'cancelled')),
  payload_redacted jsonb,
  result jsonb,
  error text,
  claimed_by text,
  claim_expires_at timestamptz,
  attempts int not null default 0,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '15 minutes')
);
create index bridge_job_status_created_idx on bridge_job (status, created_at);
alter table bridge_job enable row level security;
revoke all on bridge_job from public, anon, authenticated;
grant all on bridge_job to service_role;

-- 先标记 timeout / max_attempts，再一条 UPDATE … FOR UPDATE SKIP LOCKED 领取。
create or replace function bridge_claim(worker text, lease_seconds int default 120, max_attempts int default 3)
returns bridge_job language plpgsql security definer set search_path = public as $$
declare v bridge_job;
begin
  update bridge_job set status = 'failed',
    error = case when expires_at <= now() then 'timeout' else 'max_attempts' end
  where status in ('queued', 'running') and (
    expires_at <= now()
    or (attempts >= max_attempts and (status = 'queued' or claim_expires_at is null or claim_expires_at < now())));
  update bridge_job b set status = 'running', attempts = b.attempts + 1, claimed_by = worker,
    claim_expires_at = now() + make_interval(secs => lease_seconds)
  where b.id = (
    select id from bridge_job
    where expires_at > now() and attempts < max_attempts
      and (status = 'queued' or (status = 'running' and claim_expires_at < now()))
    order by created_at for update skip locked limit 1)
  returning * into v;
  return v;
end $$;

-- 只接受当前未过期租约的持有者。超时改为 failed 且不写 result。第 3 次失败置 failed。
create or replace function bridge_complete(p_id uuid, worker text, ok boolean, p_result jsonb, p_error text)
returns bridge_job language plpgsql security definer set search_path = public as $$
declare v bridge_job;
begin
  update bridge_job set status = 'failed', error = 'timeout'
  where id = p_id and status in ('queued', 'running') and expires_at <= now();
  update bridge_job b set
    status = case when ok then 'succeeded' when b.attempts >= 3 then 'failed' else 'queued' end,
    result = case when ok then p_result else b.result end,
    error = case when ok then null when b.attempts >= 3 then coalesce(p_error, 'max_attempts') else p_error end,
    claimed_by = case when ok or b.attempts >= 3 then b.claimed_by else null end,
    claim_expires_at = case when ok or b.attempts >= 3 then b.claim_expires_at else null end
  where b.id = p_id and b.status = 'running' and b.claimed_by = worker
    and b.claim_expires_at > now() and b.expires_at > now()
  returning * into v;
  return v;
end $$;

create or replace function bridge_purge()
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  update bridge_job set payload_redacted = null, result = null
  where created_at <= now() - interval '24 hours'
    and (payload_redacted is not null or result is not null);
  get diagnostics n = row_count;
  return n;
end $$;

revoke all on function bridge_claim(text, int, int) from public, anon, authenticated;
grant execute on function bridge_claim(text, int, int) to service_role;
revoke all on function bridge_complete(uuid, text, boolean, jsonb, text) from public, anon, authenticated;
grant execute on function bridge_complete(uuid, text, boolean, jsonb, text) to service_role;
revoke all on function bridge_purge() from public, anon, authenticated;
grant execute on function bridge_purge() to service_role;
