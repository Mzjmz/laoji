set default_transaction_read_only = on;
-- Read-only inspection. Do not select emails, resumes, JD text, secrets, filenames, or bodies.
-- With autocommit, every statement after the first runs in a read-only transaction.

-- Quota anomaly: negative counters, no effective limit, or used+reserved over the limit.
-- A user row in quota_config wins; otherwise the global row (user_id is null).
with usage as (
  select
    u.used,
    u.reserved,
    coalesce(
      (select c.default_value
         from quota_config c
        where c.key = u.key and c.user_id = u.user_id
        limit 1),
      (select c.default_value
         from quota_config c
        where c.key = u.key and c.user_id is null
        limit 1)
    ) as limit_value
  from quota_usage u
)
select count(*)::bigint as quota_anomaly_count
  from usage
 where used < 0
    or reserved < 0
    or limit_value is null
    or used + reserved > limit_value;

-- Still reserved after expires_at. Awaiting-retry rows past the quota day show up here too.
select count(*)::bigint as expired_reservation_count
  from quota_reservation
 where status = 'reserved'
   and expires_at < now();

-- Failed tasks. Status only: no error, output, or input_ref.
select source, failed_count
  from (
    select 'ai_task'::text as source, count(*)::bigint as failed_count
      from ai_task
     where status = 'failed'
    union all
    select 'ppt_project', count(*)::bigint
      from ppt_project
     where status = 'failed'
    union all
    select 'export_job', count(*)::bigint
      from export_job
     where status = 'failed'
    union all
    select 'bridge_job', count(*)::bigint
      from bridge_job
     where status = 'failed'
    union all
    select 'job_card_analyze', count(*)::bigint
      from job_card
     where analyze_status = 'failed'
    union all
    select 'job_card_questions', count(*)::bigint
      from job_card
     where questions_status = 'failed'
  ) as failed_tasks
 order by source;

-- Original objects that should already be gone (file_deleted_at is still null).
select
  count(*) filter (
    where file_deleted_at is null
      and (
           (purpose = 'resume' and redact_status in ('ok', 'failed'))
        or (parse_status in ('failed', 'scanned_pdf')
            and created_at <= now() - interval '24 hours')
        or resume_deleted_at is not null
        or delete_attempts > 0
      )
  )::bigint as pending_original_count,
  count(*) filter (
    where file_deleted_at is null
      and purpose = 'resume'
      and redact_status in ('ok', 'failed')
  )::bigint as redact_done_still_present,
  count(*) filter (
    where file_deleted_at is null
      and parse_status in ('failed', 'scanned_pdf')
      and created_at <= now() - interval '24 hours'
  )::bigint as parse_failed_over_24h,
  count(*) filter (
    where file_deleted_at is null
      and resume_deleted_at is not null
  )::bigint as resume_deleted_file_remains,
  count(*) filter (
    where file_deleted_at is null
      and delete_attempts >= 3
  )::bigint as delete_failed_alert
  from upload_file;

select current_setting('transaction_read_only') as transaction_read_only;
