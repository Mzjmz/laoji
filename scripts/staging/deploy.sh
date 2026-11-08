#!/usr/bin/env bash
# Staging deploy for docs/ops/上线runbook.md sections 1 then 8.
# Default is dry-run: print the commands. --apply executes them.
# --plan-a, or STAGING_HOST=local, is plan A: skip vercel and instead
# print or run `npm --prefix web run build` and
# `APP_ENV=staging npm --prefix web run start`.
# Without that flag, and when STAGING_HOST is not local, the vercel
# step is unchanged.
# --apply and dry-run both stop unless APP_ENV is exactly staging,
# VERCEL_ENV is not production, and the target URLs do not contain
# PROD_PROJECT_REF (20 lowercase letters or digits, from the environment).
# Plan A uses the same refusals. Target URLs: SUPABASE_URL, APP_URL,
# SUPABASE_DB_URL.
# After those checks, and before the first deploy step, run
# node scripts/staging/check-env.mjs on the env file. The path is a
# positional argument, or STAGING_ENV_FILE when the argument is omitted.
# If neither is set, stop. Dry-run prints that command. --apply runs it
# and stops when it fails. The file body is not printed.
# The migration step is scripts/check-migrations.sh only.
# Sections 2–7 are not deploy steps and are not here.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"

usage() {
  printf '%s\n' 'usage: scripts/staging/deploy.sh [--apply] [--plan-a] [env-file]'
}

APPLY=0
PLAN_A=0
ENV_FILE_ARG=
if [ "$#" -gt 3 ]; then
  usage >&2
  exit 2
fi
seen_apply=0
seen_plan_flag=0
seen_file=0
for arg in "$@"; do
  case "$arg" in
    --apply)
      seen_apply=$((seen_apply + 1))
      ;;
    --plan-a)
      seen_plan_flag=$((seen_plan_flag + 1))
      ;;
    -h|--help)
      if [ "$#" -ne 1 ]; then
        usage >&2
        exit 2
      fi
      usage
      printf '%s\n' 'default: dry-run, print commands only'
      printf '%s\n' '--plan-a or STAGING_HOST=local: skip vercel; print npm --prefix web run build and APP_ENV=staging npm --prefix web run start'
      printf '%s\n' 'env file: a positional argument, or STAGING_ENV_FILE; required after the safety checks'
      exit 0
      ;;
    -*)
      usage >&2
      exit 2
      ;;
    *)
      seen_file=$((seen_file + 1))
      ENV_FILE_ARG=$arg
      ;;
  esac
done
if [ "$seen_apply" -gt 1 ] || [ "$seen_plan_flag" -gt 1 ] || [ "$seen_file" -gt 1 ]; then
  usage >&2
  exit 2
fi
if [ "$seen_apply" -eq 1 ]; then
  APPLY=1
fi
if [ "$seen_plan_flag" -eq 1 ] || [ "${STAGING_HOST:-}" = 'local' ]; then
  PLAN_A=1
fi

refuse() {
  echo "STOP: $1" >&2
  exit 1
}

assert_safe() {
  case "$1" in
    *'db push'*|*'db reset'*|*'migration up'*|*'--prod'*|*'target=production'*|*'supabase start'*|*'supabase db'*|*'git push'*|*'npx '*)
      refuse 'command is not allowed'
      ;;
  esac
}

# Do not print "$@". Those words may contain secrets. Only print the template.
step() {
  local printed="$1"
  shift
  assert_safe "$printed"
  if [ "$APPLY" -eq 1 ]; then
    printf 'apply: %s\n' "$printed"
    "$@"
  else
    printf 'dry-run: %s\n' "$printed"
  fi
}

if [ "${APP_ENV:-}" != 'staging' ]; then
  refuse 'APP_ENV must be staging'
fi
if [ "${VERCEL_ENV:-}" = 'production' ]; then
  refuse 'VERCEL_ENV is production'
fi
if [[ ! "${PROD_PROJECT_REF:-}" =~ ^[a-z0-9]{20}$ ]]; then
  refuse 'PROD_PROJECT_REF must be 20 lowercase letters or digits'
fi

require_url() {
  local name="$1"
  local value="${2:-}"
  local hay needle
  if [ -z "$value" ]; then
    refuse "$name is unset"
  fi
  hay="${value,,}"
  needle="${PROD_PROJECT_REF,,}"
  case "$hay" in
    *"$needle"*) refuse "$name contains PROD_PROJECT_REF" ;;
  esac
}

require_url SUPABASE_URL "${SUPABASE_URL:-}"
require_url APP_URL "${APP_URL:-}"
require_url SUPABASE_DB_URL "${SUPABASE_DB_URL:-}"

# Before the first deploy step. Print the path only; do not read the file here.
ENV_FILE=$ENV_FILE_ARG
if [ -z "$ENV_FILE" ]; then
  ENV_FILE=${STAGING_ENV_FILE:-}
fi
if [ -z "$ENV_FILE" ]; then
  refuse 'env file is required'
fi
step "node scripts/staging/check-env.mjs ${ENV_FILE}" \
  node scripts/staging/check-env.mjs "$ENV_FILE" || exit $?

SQL_APP_ENV="select value #>> '{}' as app_env from system_config where key = 'app_env';"
SQL_AVATARS="select id, public from storage.buckets where id = 'avatars';"
SQL_VERSIONS="select version from supabase_migrations.schema_migrations order by version;"
SQL_CRON="select jobname, schedule from cron.job where jobname = 'quota_release_expired';"

sql() {
  step "psql \"\$SUPABASE_DB_URL\" -v ON_ERROR_STOP=1 -c \"${1}\"" \
    psql "${SUPABASE_DB_URL}" -v ON_ERROR_STOP=1 -c "${1}"
}

otp() {
  step 'curl -sS -o /dev/null -w '"'"'%{http_code}\n'"'"' -X POST "$APP_URL/api/v1/auth/otp" -H '"'"'content-type: application/json'"'"' -d '"'"'{"email":"name@example.com","agreed_terms_version":"v1"}'"'" \
    curl -sS -o /dev/null -w '%{http_code}\n' -X POST "${APP_URL}/api/v1/auth/otp" \
    -H 'content-type: application/json' \
    -d '{"email":"name@example.com","agreed_terms_version":"v1"}'
}

report() {
  local name="$1"
  local want="${2:-}"
  if [ -n "$want" ]; then
    step "bash -c 'if [ \"\${${name}:-}\" = ${want} ]; then echo ${name} ok; else echo ${name} not-${want}; fi'" \
      bash -c "if [ \"\${${name}:-}\" = ${want} ]; then echo ${name} ok; else echo ${name} not-${want}; fi"
  else
    step "bash -c 'if [ -n \"\${${name}:-}\" ]; then echo ${name} set; else echo ${name} unset; fi'" \
      bash -c "if [ -n \"\${${name}:-}\" ]; then echo ${name} set; else echo ${name} unset; fi"
  fi
}

hooks() {
  report TEST_HOOKS_ENABLED
  report NEXT_PUBLIC_API_MOCKING
}

# 1.1 环境配置
step 'test -f docs/ops/环境配置.md' test -f 'docs/ops/环境配置.md'
sql "$SQL_APP_ENV"
otp
sql "$SQL_AVATARS"

# 1.2 TEST_HOOKS 与 API_MOCKING：只报告是否为空，不打印值，不改值
hooks

# 1.3 环境变量清单：只报告名字是否已设置，不打印值
# ${name-} so an unset secret does not abort dry-run under set -u. The value is not printed.
step 'test -n "$SUPABASE_URL"' test -n "${SUPABASE_URL-}"
step 'test -n "$SUPABASE_ANON_KEY"' test -n "${SUPABASE_ANON_KEY-}"
step 'test -n "$SUPABASE_SERVICE_ROLE_KEY"' test -n "${SUPABASE_SERVICE_ROLE_KEY-}"
step 'test -n "$CRON_SECRET"' test -n "${CRON_SECRET-}"
step 'test -n "$PPT_DOWNLOAD_SIGN_SECRET"' test -n "${PPT_DOWNLOAD_SIGN_SECRET-}"
report AUTH_USE_SUPABASE_OTP true
report PREP_REPO supabase
report PPT_REPO supabase
report XAI_API_KEY

# 1.4 迁移：只调用现有检查，不应用迁移
step 'bash scripts/check-migrations.sh supabase/migrations' \
  bash scripts/check-migrations.sh supabase/migrations
sql "$SQL_VERSIONS"
sql "$SQL_CRON"

# 1.5 部署。先看 main 的 CI。方案 A 在本机构建并启动，不调用 vercel。
# 否则发布到 staging 目标。然后按环境配置再核对。
step 'gh run list --branch main --workflow ci.yml --limit 1' \
  gh run list --branch main --workflow ci.yml --limit 1
if [ "$PLAN_A" -eq 1 ]; then
  step 'npm --prefix web run build' \
    npm --prefix web run build
  step 'APP_ENV=staging npm --prefix web run start' \
    env APP_ENV=staging npm --prefix web run start
else
  step 'vercel deploy --cwd web --target=staging --yes' \
    vercel deploy --cwd web --target=staging --yes
fi
sql "$SQL_APP_ENV"
otp
sql "$SQL_AVATARS"
report XAI_API_KEY
hooks

# 8. 健康检查
step 'curl -sS -o /dev/null -w '"'"'%{http_code}\n'"'"' "$APP_URL/api/health"' \
  curl -sS -o /dev/null -w '%{http_code}\n' "${APP_URL}/api/health"
step 'curl -sS -o /dev/null -w '"'"'%{http_code}\n'"'"' "$APP_URL/api/health?deep=1"' \
  curl -sS -o /dev/null -w '%{http_code}\n' "${APP_URL}/api/health?deep=1"
