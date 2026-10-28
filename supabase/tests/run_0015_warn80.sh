#!/usr/bin/env bash
# MIG-0015：空库重放 0001–0014，再覆盖 (a) 前滚 (b)(c) 结算才写日志 (d) 回滚恢复旧行为 (e) 再前滚。
# 只连本机。SUPABASE_URL / DATABASE_URL 有值就停，避免误连别的库。
set -euo pipefail

PGHOST="${PGHOST:-127.0.0.1}"
PGPORT="${PGPORT:-5432}"
PGUSER="${PGUSER:-postgres}"
DB="${PGDATABASE:-mig0015test}"
export PGHOST PGPORT PGUSER

echo "target host: ${PGHOST}"
echo "target port: ${PGPORT}"
echo "target db: ${DB}"

case "${PGHOST}" in
  *prod*) echo "STOP: host contains prod"; exit 2 ;;
  localhost|127.0.0.1) ;;
  *) echo "STOP: host ${PGHOST} is not localhost/127.0.0.1"; exit 2 ;;
esac
if [ -n "${DATABASE_URL:-}" ] || [ -n "${SUPABASE_URL:-}" ]; then
  echo "STOP: DATABASE_URL or SUPABASE_URL is set"
  exit 2
fi

D="$(cd "$(dirname "$0")" && pwd)"
M="$D/../migrations"
PSQL=(psql -q -X -v ON_ERROR_STOP=1 -h "$PGHOST" -p "$PGPORT" -U "$PGUSER")
CRON_EXT_RE='create[[:space:]]+extension[[:space:]]+(if[[:space:]]+not[[:space:]]+exists[[:space:]]+)?pg_cron'

ensure_cron_stub() {
  "${PSQL[@]}" -d "$DB" <<'SQL'
create schema if not exists cron;
create table if not exists cron.job (
  jobid bigserial primary key, schedule text not null, command text not null, jobname text unique
);
create or replace function cron.schedule(p_name text, p_schedule text, p_command text) returns bigint
language sql as $$
  insert into cron.job(jobname, schedule, command) values (p_name, p_schedule, p_command)
  on conflict (jobname) do update set schedule = excluded.schedule, command = excluded.command
  returning jobid $$;
create or replace function cron.unschedule(p_jobid bigint) returns boolean
language plpgsql as $$ begin delete from cron.job where jobid = p_jobid; return found; end $$;
create or replace function cron.unschedule(p_name text) returns boolean
language plpgsql as $$ begin delete from cron.job where jobname = p_name; return found; end $$;
SQL
}

apply() {
  local f="$1"
  local base
  base="$(basename "$f")"
  echo "apply $base"
  if grep -E -qi "$CRON_EXT_RE" "$f"; then
    ensure_cron_stub
    grep -E -vi "$CRON_EXT_RE" "$f" | "${PSQL[@]}" -d "$DB" -f -
  else
    "${PSQL[@]}" -d "$DB" -f "$f"
  fi
}

"${PSQL[@]}" -d postgres -c "select 1" >/dev/null
"${PSQL[@]}" -d postgres -c "drop database if exists ${DB};"
"${PSQL[@]}" -d postgres -c "create database ${DB};"
apply "$D/supabase_stub.sql"

shopt -s nullglob
for f in "$M"/*.sql; do
  case "$(basename "$f")" in
    0015_*) continue ;;
  esac
  apply "$f"
done

echo "== (a) up on fresh 0001-0014 =="
apply "$M/0015_warn80_on_settle.sql"
echo "== up again is clean before down =="
apply "$M/0015_warn80_on_settle.sql"
echo "== (b)(c) settle-time warn =="
"${PSQL[@]}" -d "$DB" -f "$D/smoke_0015.sql"

echo "== (d) down restores reserve-time warn =="
apply "$M/down/0015_warn80_on_settle.down.sql"
"${PSQL[@]}" -d "$DB" -f "$D/smoke_0015_down.sql"

echo "== (e) up again after down =="
apply "$M/0015_warn80_on_settle.sql"
"${PSQL[@]}" -d "$DB" -f "$D/smoke_0015.sql"

echo "run_0015_warn80 ok"
