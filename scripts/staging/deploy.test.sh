#!/usr/bin/env bash
# Dry-run and refusal only. --apply runs only when a guard fails, including
# check-env on a fixture that is missing PREP_REPO. Never calls deploy.sh
# --apply when the guards would pass. Never points --apply at a real env file.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DEPLOY="$ROOT/scripts/staging/deploy.sh"
REAL_BASH="$(command -v bash)"
REAL_PATH="$PATH"
TMP="$(mktemp -d)"
# The missing-PREP_REPO fixture is on a repo-relative path so Windows node can read it.
trap 'rm -rf "$TMP"; rm -f "$ROOT/scripts/staging/.missing-prep.env"' EXIT
FAKE="$TMP/bin"
CANARY="$TMP/canary"
mkdir -p "$FAKE"

for cmd in bash sh psql curl vercel gh git supabase npx docker npm env; do
  printf '#!%s\nprintf "%%s\\n" "%s" >> "%s"\nexit 0\n' "$REAL_BASH" "$cmd" "$CANARY" > "$FAKE/$cmd"
  chmod +x "$FAKE/$cmd"
done

REF='aaaaaaaaaaaaaaaaaaaa'
STAGING_URL='https://bbbbbbbbbbbbbbbbbbbb.supabase.co'
APP_URL_VALUE='https://staging.example.test'
DB_URL_VALUE='postgresql://staging.example.test:5432/postgres'
ANON='fake-anon-not-a-jwt'
ROLE='fake-service-role-not-a-jwt'
CRON='fake-cron-secret'
SIGN='fake-ppt-sign-secret'
XAI='fake-xai-key'

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

# --expect-fail is required before --apply. A passing --apply is rejected here.
run_with() {
  local expect_fail=0
  if [ "${1:-}" = --expect-fail ]; then
    expect_fail=1
    shift
  fi
  local env_args=()
  local deploy_args=()
  while [ $# -gt 0 ]; do
    case "$1" in
      --) shift; deploy_args=("$@"); break ;;
      *) env_args+=("$1"); shift ;;
    esac
  done
  local arg
  if [ "$expect_fail" -eq 0 ]; then
    for arg in "${deploy_args[@]+"${deploy_args[@]}"}"; do
      if [ "$arg" = --apply ]; then
        fail 'refusing to test a successful --apply'
      fi
    done
  fi
  rm -f "$CANARY"
  : > "$TMP/out"
  : > "$TMP/err"
  set +e
  env -i "${env_args[@]}" "$REAL_BASH" "$DEPLOY" "${deploy_args[@]+"${deploy_args[@]}"}" >"$TMP/out" 2>"$TMP/err"
  LAST_CODE=$?
  set -e
}

base_env() {
  printf '%s\n' \
    "PATH=$FAKE:$REAL_PATH" \
    "HOME=$HOME" \
    "APP_ENV=staging" \
    "PROD_PROJECT_REF=$REF" \
    "SUPABASE_URL=$STAGING_URL" \
    "APP_URL=$APP_URL_VALUE" \
    "SUPABASE_DB_URL=$DB_URL_VALUE" \
    "SUPABASE_ANON_KEY=$ANON" \
    "SUPABASE_SERVICE_ROLE_KEY=$ROLE" \
    "CRON_SECRET=$CRON" \
    "PPT_DOWNLOAD_SIGN_SECRET=$SIGN" \
    "XAI_API_KEY=$XAI" \
    'STAGING_ENV_FILE=web/.env.staging.example'
}

mapfile -t BASE < <(base_env)

assert_no_exec() {
  if [ -s "$CANARY" ]; then
    fail 'a command was executed'
  fi
}

assert_no_secrets() {
  local secret
  for secret in "$REF" 'bbbbbbbbbbbbbbbbbbbb' 'staging.example.test' "$ANON" "$ROLE" "$CRON" "$SIGN" "$XAI"; do
    if grep -F -q -e "$secret" "$TMP/out" "$TMP/err"; then
      fail 'output contains a target value or fake secret'
    fi
  done
}

assert_dry_run() {
  [ "$LAST_CODE" -eq 0 ] || fail "dry-run exit $LAST_CODE"
  assert_no_exec
  assert_no_secrets
  [ -s "$TMP/out" ] || fail 'dry-run printed nothing'
  local line first n=0
  IFS= read -r first < "$TMP/out"
  [[ "$first" == 'dry-run: node scripts/staging/check-env.mjs '* ]] || fail 'check-env is not the first command'
  while IFS= read -r line; do
    n=$((n + 1))
    [[ "$line" == dry-run:\ * ]] || fail 'stdout is not a dry-run line'
  done < "$TMP/out"
  if grep -F -q 'apply:' "$TMP/out"; then
    fail 'dry-run printed apply'
  fi
  local lines
  lines="$(grep -c . "$TMP/out")"
  [ "$lines" -eq 29 ] || fail "expected 29 commands, got $lines"
  [ "$n" -eq 29 ] || fail "expected 29 commands, got $n"
  local bad
  for bad in 'db push' 'db reset' 'migration up' '--prod' 'target=production' 'supabase start' 'supabase db' 'git push' 'npx '; do
    if grep -F -q -e "$bad" "$TMP/out" "$TMP/err"; then
      fail "forbidden text: $bad"
    fi
  done
  if [ -s "$TMP/err" ]; then
    fail 'dry-run wrote to stderr'
  fi
}

line_of() {
  local nth="$1"
  local needle="$2"
  local n=0 i=0 line
  while IFS= read -r line; do
    i=$((i + 1))
    if [[ "$line" == *"$needle"* ]]; then
      n=$((n + 1))
      if [ "$n" -eq "$nth" ]; then
        echo "$i"
        return 0
      fi
    fi
  done < "$TMP/out"
  fail "missing occurrence $nth of $needle"
}

assert_before() {
  local left right
  left="$(line_of "$1" "$2")"
  right="$(line_of "$3" "$4")"
  [ "$left" -lt "$right" ] || fail "order: $2 (#$1) then $4 (#$3)"
}

expect_refuse() {
  local needle="$1"
  [ "$LAST_CODE" -ne 0 ] || fail 'expected a non-zero exit'
  assert_no_exec
  assert_no_secrets
  if grep -E -q '^(dry-run|apply):' "$TMP/out"; then
    fail 'refusal printed a step'
  fi
  grep -F -q "STOP: $needle" "$TMP/err" || fail "stderr missing STOP: $needle"
}

echo 'case: dry-run'
run_with "${BASE[@]}" --
assert_dry_run
assert_before 1 'docs/ops/环境配置.md' 1 'system_config'
assert_before 1 'system_config' 1 '/api/v1/auth/otp'
assert_before 1 '/api/v1/auth/otp' 1 'storage.buckets'
assert_before 1 'storage.buckets' 1 'TEST_HOOKS_ENABLED'
assert_before 1 'TEST_HOOKS_ENABLED' 1 'NEXT_PUBLIC_API_MOCKING'
assert_before 1 'NEXT_PUBLIC_API_MOCKING' 1 'SUPABASE_ANON_KEY'
assert_before 1 'SUPABASE_ANON_KEY' 1 'SUPABASE_SERVICE_ROLE_KEY'
assert_before 1 'SUPABASE_SERVICE_ROLE_KEY' 1 'CRON_SECRET'
assert_before 1 'CRON_SECRET' 1 'PPT_DOWNLOAD_SIGN_SECRET'
assert_before 1 'PPT_DOWNLOAD_SIGN_SECRET' 1 'AUTH_USE_SUPABASE_OTP'
assert_before 1 'AUTH_USE_SUPABASE_OTP' 1 'PREP_REPO'
assert_before 1 'PREP_REPO' 1 'PPT_REPO'
assert_before 1 'PPT_REPO' 1 'XAI_API_KEY'
assert_before 1 'XAI_API_KEY' 1 'scripts/check-migrations.sh'
assert_before 1 'scripts/check-migrations.sh' 1 'schema_migrations'
assert_before 1 'schema_migrations' 1 'quota_release_expired'
assert_before 1 'quota_release_expired' 1 'gh run list'
assert_before 1 'gh run list' 1 'vercel deploy --cwd web --target=staging --yes'
assert_before 1 'vercel deploy --cwd web --target=staging --yes' 2 'system_config'
assert_before 2 'system_config' 2 '/api/v1/auth/otp'
assert_before 2 '/api/v1/auth/otp' 2 'storage.buckets'
assert_before 2 'storage.buckets' 2 'XAI_API_KEY'
assert_before 2 'XAI_API_KEY' 2 'TEST_HOOKS_ENABLED'
assert_before 2 'TEST_HOOKS_ENABLED' 1 '/api/health'
assert_before 1 '/api/health' 1 'deep=1'
[ "$(grep -c 'scripts/check-migrations.sh' "$TMP/out")" -eq 1 ] || fail 'migration check count'
[ "$(grep -c 'vercel deploy' "$TMP/out")" -eq 1 ] || fail 'vercel count'

echo 'case: dry-run without secret values'
run_with \
  "PATH=$FAKE:$REAL_PATH" \
  "HOME=$HOME" \
  'APP_ENV=staging' \
  "PROD_PROJECT_REF=$REF" \
  "SUPABASE_URL=$STAGING_URL" \
  "APP_URL=$APP_URL_VALUE" \
  "SUPABASE_DB_URL=$DB_URL_VALUE" \
  'STAGING_ENV_FILE=web/.env.staging.example' \
  --
assert_dry_run
[ "$(grep -c 'scripts/check-migrations.sh' "$TMP/out")" -eq 1 ] || fail 'migration check count'

echo 'case: APP_ENV unset, dry-run'
run_with --expect-fail \
  "PATH=$FAKE:$REAL_PATH" \
  "HOME=$HOME" \
  "PROD_PROJECT_REF=$REF" \
  "SUPABASE_URL=$STAGING_URL" \
  "APP_URL=$APP_URL_VALUE" \
  "SUPABASE_DB_URL=$DB_URL_VALUE" \
  --
expect_refuse 'APP_ENV must be staging'

echo 'case: APP_ENV unset, --apply'
run_with --expect-fail \
  "PATH=$FAKE:$REAL_PATH" \
  "HOME=$HOME" \
  "PROD_PROJECT_REF=$REF" \
  "SUPABASE_URL=$STAGING_URL" \
  "APP_URL=$APP_URL_VALUE" \
  "SUPABASE_DB_URL=$DB_URL_VALUE" \
  -- --apply
expect_refuse 'APP_ENV must be staging'

echo 'case: APP_ENV=production, --apply'
run_with --expect-fail \
  "PATH=$FAKE:$REAL_PATH" \
  "HOME=$HOME" \
  'APP_ENV=production' \
  "PROD_PROJECT_REF=$REF" \
  "SUPABASE_URL=$STAGING_URL" \
  "APP_URL=$APP_URL_VALUE" \
  "SUPABASE_DB_URL=$DB_URL_VALUE" \
  -- --apply
expect_refuse 'APP_ENV must be staging'

echo 'case: production ref in SUPABASE_URL, --apply'
run_with --expect-fail \
  "PATH=$FAKE:$REAL_PATH" \
  "HOME=$HOME" \
  'APP_ENV=staging' \
  "PROD_PROJECT_REF=$REF" \
  "SUPABASE_URL=https://${REF}.supabase.co" \
  "APP_URL=$APP_URL_VALUE" \
  "SUPABASE_DB_URL=$DB_URL_VALUE" \
  -- --apply
expect_refuse 'SUPABASE_URL contains PROD_PROJECT_REF'

echo 'case: production ref in APP_URL, --apply'
run_with --expect-fail \
  "PATH=$FAKE:$REAL_PATH" \
  "HOME=$HOME" \
  'APP_ENV=staging' \
  "PROD_PROJECT_REF=$REF" \
  "SUPABASE_URL=$STAGING_URL" \
  "APP_URL=https://staging.example.test/${REF}" \
  "SUPABASE_DB_URL=$DB_URL_VALUE" \
  -- --apply
expect_refuse 'APP_URL contains PROD_PROJECT_REF'

echo 'case: production ref in SUPABASE_DB_URL, dry-run'
run_with --expect-fail \
  "PATH=$FAKE:$REAL_PATH" \
  "HOME=$HOME" \
  'APP_ENV=staging' \
  "PROD_PROJECT_REF=$REF" \
  "SUPABASE_URL=$STAGING_URL" \
  "APP_URL=$APP_URL_VALUE" \
  "SUPABASE_DB_URL=postgresql://${REF}.example.test:5432/postgres" \
  --
expect_refuse 'SUPABASE_DB_URL contains PROD_PROJECT_REF'

echo 'case: production ref differs only by case, --apply'
run_with --expect-fail \
  "PATH=$FAKE:$REAL_PATH" \
  "HOME=$HOME" \
  'APP_ENV=staging' \
  "PROD_PROJECT_REF=$REF" \
  "SUPABASE_URL=https://AAAAAAAAAAAAAAAAAAAA.supabase.co" \
  "APP_URL=$APP_URL_VALUE" \
  "SUPABASE_DB_URL=$DB_URL_VALUE" \
  -- --apply
expect_refuse 'SUPABASE_URL contains PROD_PROJECT_REF'

echo 'case: VERCEL_ENV=production, --apply'
run_with --expect-fail \
  "PATH=$FAKE:$REAL_PATH" \
  "HOME=$HOME" \
  'APP_ENV=staging' \
  'VERCEL_ENV=production' \
  "PROD_PROJECT_REF=$REF" \
  "SUPABASE_URL=$STAGING_URL" \
  "APP_URL=$APP_URL_VALUE" \
  "SUPABASE_DB_URL=$DB_URL_VALUE" \
  -- --apply
expect_refuse 'VERCEL_ENV is production'

assert_plan_a_dry_run() {
  [ "$LAST_CODE" -eq 0 ] || fail "plan-a dry-run exit $LAST_CODE"
  assert_no_exec
  assert_no_secrets
  [ -s "$TMP/out" ] || fail 'plan-a dry-run printed nothing'
  local line first
  IFS= read -r first < "$TMP/out"
  [[ "$first" == 'dry-run: node scripts/staging/check-env.mjs '* ]] || fail 'check-env is not the first command'
  while IFS= read -r line; do
    [[ "$line" == dry-run:\ * ]] || fail 'stdout is not a dry-run line'
  done < "$TMP/out"
  if grep -F -q 'apply:' "$TMP/out"; then
    fail 'dry-run printed apply'
  fi
  if grep -F -q -e 'vercel' "$TMP/out" "$TMP/err"; then
    fail 'plan-a printed vercel'
  fi
  local lines
  lines="$(grep -c . "$TMP/out")"
  [ "$lines" -eq 30 ] || fail "expected 30 commands, got $lines"
  local bad
  for bad in 'db push' 'db reset' 'migration up' '--prod' 'target=production' 'supabase start' 'supabase db' 'git push' 'npx '; do
    if grep -F -q -e "$bad" "$TMP/out" "$TMP/err"; then
      fail "forbidden text: $bad"
    fi
  done
  if [ -s "$TMP/err" ]; then
    fail 'dry-run wrote to stderr'
  fi
  grep -F -q 'dry-run: npm --prefix web run build' "$TMP/out" || fail 'missing build'
  grep -F -q 'dry-run: APP_ENV=staging npm --prefix web run start' "$TMP/out" || fail 'missing start'
  [ "$(grep -c 'npm --prefix web run build' "$TMP/out")" -eq 1 ] || fail 'build count'
  [ "$(grep -c 'APP_ENV=staging npm --prefix web run start' "$TMP/out")" -eq 1 ] || fail 'start count'
  [ "$(grep -c 'scripts/check-migrations.sh' "$TMP/out")" -eq 1 ] || fail 'migration check count'
}

echo 'case: plan-a dry-run has no vercel'
run_with "${BASE[@]}" -- --plan-a
assert_plan_a_dry_run
assert_before 1 'gh run list' 1 'npm --prefix web run build'
assert_before 1 'npm --prefix web run build' 1 'APP_ENV=staging npm --prefix web run start'
assert_before 1 'APP_ENV=staging npm --prefix web run start' 2 'system_config'
assert_before 2 'system_config' 1 '/api/health'

echo 'case: STAGING_HOST=local dry-run has no vercel'
run_with "${BASE[@]}" 'STAGING_HOST=local' --
assert_plan_a_dry_run
assert_before 1 'gh run list' 1 'npm --prefix web run build'
assert_before 1 'npm --prefix web run build' 1 'APP_ENV=staging npm --prefix web run start'

echo 'case: STAGING_HOST other than local stays on vercel'
run_with "${BASE[@]}" 'STAGING_HOST=remote' --
assert_dry_run
[ "$(grep -c 'vercel deploy' "$TMP/out")" -eq 1 ] || fail 'vercel count'

echo 'case: plan-a APP_ENV=dev, dry-run'
run_with --expect-fail \
  "PATH=$FAKE:$REAL_PATH" \
  "HOME=$HOME" \
  'APP_ENV=dev' \
  "PROD_PROJECT_REF=$REF" \
  "SUPABASE_URL=$STAGING_URL" \
  "APP_URL=$APP_URL_VALUE" \
  "SUPABASE_DB_URL=$DB_URL_VALUE" \
  -- --plan-a
expect_refuse 'APP_ENV must be staging'

echo 'case: STAGING_HOST=local APP_ENV unset, dry-run'
run_with --expect-fail \
  "PATH=$FAKE:$REAL_PATH" \
  "HOME=$HOME" \
  'STAGING_HOST=local' \
  "PROD_PROJECT_REF=$REF" \
  "SUPABASE_URL=$STAGING_URL" \
  "APP_URL=$APP_URL_VALUE" \
  "SUPABASE_DB_URL=$DB_URL_VALUE" \
  --
expect_refuse 'APP_ENV must be staging'

echo 'case: plan-a production ref in SUPABASE_URL, dry-run'
run_with --expect-fail \
  "PATH=$FAKE:$REAL_PATH" \
  "HOME=$HOME" \
  'APP_ENV=staging' \
  "PROD_PROJECT_REF=$REF" \
  "SUPABASE_URL=https://${REF}.supabase.co" \
  "APP_URL=$APP_URL_VALUE" \
  "SUPABASE_DB_URL=$DB_URL_VALUE" \
  -- --plan-a
expect_refuse 'SUPABASE_URL contains PROD_PROJECT_REF'

echo 'case: STAGING_HOST=local production ref in SUPABASE_DB_URL, dry-run'
run_with --expect-fail \
  "PATH=$FAKE:$REAL_PATH" \
  "HOME=$HOME" \
  'APP_ENV=staging' \
  'STAGING_HOST=local' \
  "PROD_PROJECT_REF=$REF" \
  "SUPABASE_URL=$STAGING_URL" \
  "APP_URL=$APP_URL_VALUE" \
  "SUPABASE_DB_URL=postgresql://${REF}.example.test:5432/postgres" \
  --
expect_refuse 'SUPABASE_DB_URL contains PROD_PROJECT_REF'

echo 'case: plan-a VERCEL_ENV=production, dry-run'
run_with --expect-fail \
  "PATH=$FAKE:$REAL_PATH" \
  "HOME=$HOME" \
  'APP_ENV=staging' \
  'VERCEL_ENV=production' \
  "PROD_PROJECT_REF=$REF" \
  "SUPABASE_URL=$STAGING_URL" \
  "APP_URL=$APP_URL_VALUE" \
  "SUPABASE_DB_URL=$DB_URL_VALUE" \
  -- --plan-a
expect_refuse 'VERCEL_ENV is production'

echo 'case: bad usage does not execute'
run_with --expect-fail "${BASE[@]}" -- --apply --extra
[ "$LAST_CODE" -ne 0 ] || fail 'bad usage exited 0'
assert_no_exec
if grep -E -q '^(dry-run|apply):' "$TMP/out"; then
  fail 'bad usage printed a step'
fi

echo 'case: dry-run prints check-env from the argument'
run_with \
  "PATH=$FAKE:$REAL_PATH" \
  "HOME=$HOME" \
  'APP_ENV=staging' \
  "PROD_PROJECT_REF=$REF" \
  "SUPABASE_URL=$STAGING_URL" \
  "APP_URL=$APP_URL_VALUE" \
  "SUPABASE_DB_URL=$DB_URL_VALUE" \
  -- web/.env.staging.example
assert_dry_run
grep -F -q 'dry-run: node scripts/staging/check-env.mjs web/.env.staging.example' "$TMP/out" \
  || fail 'missing check-env line'
assert_before 1 'scripts/staging/check-env.mjs' 1 'docs/ops/环境配置.md'

echo 'case: no env file is refused'
run_with --expect-fail \
  "PATH=$FAKE:$REAL_PATH" \
  "HOME=$HOME" \
  'APP_ENV=staging' \
  "PROD_PROJECT_REF=$REF" \
  "SUPABASE_URL=$STAGING_URL" \
  "APP_URL=$APP_URL_VALUE" \
  "SUPABASE_DB_URL=$DB_URL_VALUE" \
  --
expect_refuse 'env file is required'

echo 'case: apply missing PREP_REPO runs no later step'
NODE_FILE='scripts/staging/.missing-prep.env'
grep -v -E '^(export[[:space:]]+)?PREP_REPO=' "$ROOT/web/.env.staging.example" > "$ROOT/$NODE_FILE"
if grep -E -q '^(export[[:space:]]+)?PREP_REPO=' "$ROOT/$NODE_FILE"; then
  fail 'fixture still assigns PREP_REPO'
fi
if ! grep -E -q '^(export[[:space:]]+)?PREP_REPO=' "$ROOT/web/.env.staging.example"; then
  fail 'example has no PREP_REPO assignment'
fi
# This bash does not resolve node.exe via PATHEXT. Point `node` at the real binary.
# Later commands stay the stubs in FAKE. The shim is not a canary.
NODE_DIR="$TMP/node-bin"
mkdir -p "$NODE_DIR"
NODE_EXE=
old_ifs=$IFS
IFS=:
for dir in $REAL_PATH; do
  if [ -f "$dir/node" ]; then
    NODE_EXE=$dir/node
    break
  fi
  if [ -f "$dir/node.exe" ]; then
    NODE_EXE=$dir/node.exe
    break
  fi
done
IFS=$old_ifs
[ -n "$NODE_EXE" ] || fail 'node is not on PATH'
printf '#!%s\nexec %q "$@"\n' "$REAL_BASH" "$NODE_EXE" > "$NODE_DIR/node"
chmod +x "$NODE_DIR/node"
WIN_ENV=()
for name in SYSTEMROOT SYSTEMDRIVE PATHEXT COMSPEC TEMP TMP USERPROFILE APPDATA LOCALAPPDATA; do
  if [ -n "${!name:-}" ]; then
    WIN_ENV+=("${name}=${!name}")
  fi
done
run_with --expect-fail \
  "${WIN_ENV[@]+"${WIN_ENV[@]}"}" \
  "PATH=$NODE_DIR:$FAKE:$REAL_PATH" \
  "HOME=$HOME" \
  'APP_ENV=staging' \
  "PROD_PROJECT_REF=$REF" \
  "SUPABASE_URL=$STAGING_URL" \
  "APP_URL=$APP_URL_VALUE" \
  "SUPABASE_DB_URL=$DB_URL_VALUE" \
  "SUPABASE_ANON_KEY=$ANON" \
  "SUPABASE_SERVICE_ROLE_KEY=$ROLE" \
  "CRON_SECRET=$CRON" \
  "PPT_DOWNLOAD_SIGN_SECRET=$SIGN" \
  "XAI_API_KEY=$XAI" \
  -- --apply "$NODE_FILE"
[ "$LAST_CODE" -ne 0 ] || fail 'apply with missing PREP_REPO exited 0'
if [ -s "$CANARY" ]; then
  fail 'a later command was executed'
fi
assert_no_secrets
apply_lines="$(grep -c . "$TMP/out" || true)"
[ "$apply_lines" -eq 1 ] || fail "expected only the check-env apply line, got $apply_lines"
grep -F -q "apply: node scripts/staging/check-env.mjs ${NODE_FILE}" "$TMP/out" \
  || fail 'apply did not run check-env'
if grep -E -q 'psql|vercel|check-migrations|npm --prefix|api/health' "$TMP/out"; then
  fail 'a later step was printed'
fi
grep -F -q 'PREP_REPO' "$TMP/err" || fail 'stderr did not report PREP_REPO'

echo 'deploy.test.sh ok'
