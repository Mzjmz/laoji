#!/usr/bin/env bash
# BE-1/BE-3：按 migrations/ 实际文件名顺序重放（不写死编号），再跑冒烟。
# 需本机 Postgres + pgvector。含 create extension pg_cron 的文件在扩展不可用时跳过（0007 仅 Supabase）。
# smoke_0008.sql 仅当 migrations 里存在 0008_*.sql 时执行。
# smoke_0009/0010/0011.sql 仅当 migrations 里存在对应编号时执行。smoke_be1.sql 只断言 0001–0007。
# 本机无 pg_cron 时：先建最小 cron 桩（cron.job + schedule/unschedule），再去掉 0007 的 create extension 行后照常执行，
# 这样 0007 的 SQL 本身也被执行过；smoke_0007.sql 直接以 service_role 调 quota_release_expired() 断言释放逻辑。
# 第二轮：在同一个库上重放 0006/0008/0009/0010/0011，任何报错即失败，锁住幂等性。
# PSQL_URL：若设置，用该 URI 代替 sudo -u postgres。URI 的主机只能是 127.0.0.1 或 localhost，
# 且必须带维护库名（通常是 /postgres）。脚本仍会在该实例上删掉并重建 be1test。未设置时走原来的 sudo 路径。
set -euo pipefail

D="$(cd "$(dirname "$0")" && pwd)"
M="$D/../migrations"
DB=be1test

if [ -n "${PSQL_URL:-}" ]; then
  case "$PSQL_URL" in
    postgresql://*|postgres://*) ;;
    *) echo "STOP: PSQL_URL must be a postgresql:// URI" >&2; exit 2 ;;
  esac
  _rest="${PSQL_URL#*://}"
  _rest="${_rest#*@}"
  _rest="${_rest%%\?*}"
  _host="${_rest%%[:/]*}"
  case "$_host" in
    127.0.0.1|localhost) ;;
    *) echo "STOP: PSQL_URL host must be 127.0.0.1 or localhost" >&2; exit 2 ;;
  esac
  case "$PSQL_URL" in
    postgresql://*/*|postgres://*/*) ;;
    *) echo "STOP: PSQL_URL must include a database name" >&2; exit 2 ;;
  esac
  _noq="${PSQL_URL%%\?*}"
  _q=""
  if [ "$PSQL_URL" != "$_noq" ]; then
    _q="?${PSQL_URL#*\?}"
  fi
  PSQL=(psql -q -X -v ON_ERROR_STOP=1 -d "${_noq%/*}/${DB}${_q}")
  psql -q -X -v ON_ERROR_STOP=1 -d "$PSQL_URL" -c "select pg_terminate_backend(pid) from pg_stat_activity where datname = '${DB}' and pid <> pg_backend_pid();" >/dev/null
  psql -q -X -v ON_ERROR_STOP=1 -d "$PSQL_URL" -c "drop database if exists ${DB};"
  psql -q -X -v ON_ERROR_STOP=1 -d "$PSQL_URL" -c "create database ${DB};"
else
  PSQL=(sudo -u postgres psql -q -X -v ON_ERROR_STOP=1 -d "$DB")
  sudo -u postgres dropdb --if-exists "$DB"
  sudo -u postgres createdb "$DB"
fi
"${PSQL[@]}" -f "$D/supabase_stub.sql"

has_pg_cron=0
if "${PSQL[@]}" -tAc "select 1 from pg_available_extensions where name = 'pg_cron'" | grep -q 1; then
  has_pg_cron=1
fi

CRON_EXT_RE='create[[:space:]]+extension[[:space:]]+(if[[:space:]]+not[[:space:]]+exists[[:space:]]+)?pg_cron'

# 从 stdin 读 SQL 执行；出错则打印输出并以 psql 的退出码退出
apply_sql() {
  local name="$1" out status
  set +e
  out="$("${PSQL[@]}" -f - 2>&1)"
  status=$?
  set -e
  printf '%s\n' "$out" | grep -v 'NOTICE:' || true
  if [ "$status" -ne 0 ]; then
    echo "FAIL $name" >&2
    exit "$status"
  fi
}

# 冒烟包在事务里执行并回滚：不留数据，第二轮可原样重跑
run_smoke() {
  local f="$D/$1.sql"
  { echo 'begin;'; cat "$f"; echo 'rollback;'; } | "${PSQL[@]}" -f - || { echo "FAIL $1" >&2; exit 3; }
}

# 最小 pg_cron 桩：只够 0007 的 schedule/unschedule 与 smoke_0007 查询 cron.job
ensure_cron_stub() {
  "${PSQL[@]}" <<'SQL'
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

shopt -s nullglob
mapfile -t files < <(printf '%s\n' "$M"/*.sql | sort)
if [ "${#files[@]}" -eq 0 ]; then
  echo "无迁移文件"
  exit 1
fi

has_0008=0
has_0009=0
has_0010=0
has_0011=0
has_0015=0
for f in "${files[@]}"; do
  base="$(basename "$f")"
  if [[ "$base" == 0008_* ]]; then
    has_0008=1
  fi
  if [[ "$base" == 0009_* ]]; then
    has_0009=1
  fi
  if [[ "$base" == 0010_* ]]; then
    has_0010=1
  fi
  if [[ "$base" == 0011_* ]]; then
    has_0011=1
  fi
  if [[ "$base" == 0015_* ]]; then
    has_0015=1
  fi
  if [ "$has_pg_cron" -eq 0 ] && grep -E -qi "$CRON_EXT_RE" "$f"; then
    echo "apply $base（本机无 pg_cron：cron 桩 + 去掉 create extension）"
    ensure_cron_stub
    apply_sql "$base" < <(grep -E -vi "$CRON_EXT_RE" "$f")
    continue
  fi
  echo "apply $base"
  apply_sql "$base" < "$f"
done

run_smoke smoke_be1
if [ "$has_0008" -eq 1 ]; then
  run_smoke smoke_0008
else
  echo "skip smoke_0008（migrations 中无 0008）"
fi
if [ "$has_0009" -eq 1 ]; then
  run_smoke smoke_0009
else
  echo "skip smoke_0009（migrations 中无 0009）"
fi
if [ "$has_0010" -eq 1 ]; then run_smoke smoke_0010; else echo "skip smoke_0010（migrations 中无 0010）"; fi
if [ "$has_0011" -eq 1 ]; then run_smoke smoke_0011; else echo "skip smoke_0011（migrations 中无 0011）"; fi
if [ "$has_0015" -eq 1 ]; then run_smoke smoke_0015; else echo "skip smoke_0015（migrations 中无 0015）"; fi
run_smoke smoke_0007

# 第二轮：重放 0006/0008/0009（要求可重复执行），任一报错即失败
echo "== 第二轮：重放 0006/0008/0009/0010/0011/0015 =="
for p in 0006 0008 0009 0010 0011 0015; do
  for f in "$M"/${p}_*.sql; do
    echo "reapply $(basename "$f")"
    apply_sql "reapply $(basename "$f")" < "$f"
  done
done

# 第二轮重放后再跑一遍全部冒烟，确认重放没有破坏数据或函数
echo "== 第二轮：重跑冒烟 =="
run_smoke smoke_be1
run_smoke smoke_0007
if [ "$has_0008" -eq 1 ]; then run_smoke smoke_0008; fi
if [ "$has_0009" -eq 1 ]; then run_smoke smoke_0009; fi
if [ "$has_0010" -eq 1 ]; then run_smoke smoke_0010; fi
if [ "$has_0011" -eq 1 ]; then run_smoke smoke_0011; fi
if [ "$has_0015" -eq 1 ]; then run_smoke smoke_0015; fi
echo "run_empty_db ok"
