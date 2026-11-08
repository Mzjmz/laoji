#!/usr/bin/env bash
# Refusal paths only. A fake docker on PATH records calls. Compose files live in a temp dir.
# Never starts a daemon and never calls the real docker binary.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="$ROOT/scripts/db-docker.sh"
REAL_BASH="$(command -v bash)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

REPO="$WORK/repo"
FAKE_BIN="$WORK/bin"
LOG="$WORK/docker-calls"
mkdir -p "$REPO/scripts" "$FAKE_BIN"
cp "$SRC" "$REPO/scripts/db-docker.sh"
chmod +x "$REPO/scripts/db-docker.sh"

cat > "$FAKE_BIN/docker" << EOF
#!/usr/bin/env bash
printf '%s\n' "\$*" >> '$LOG'
exit 0
EOF
chmod +x "$FAKE_BIN/docker"

SAFE_PATH="$FAKE_BIN:/usr/bin:/bin"
LAST_CODE=0

fail() {
  echo "FAIL: $*" >&2
  if [ -s "$LOG" ]; then
    echo 'docker log:' >&2
    cat "$LOG" >&2
  fi
  if [ -s "$WORK/err" ]; then
    echo 'stderr:' >&2
    cat "$WORK/err" >&2
  fi
  exit 1
}

call_count() {
  if [ ! -s "$LOG" ]; then
    printf '0\n'
    return
  fi
  grep -c . "$LOG" || true
}

write_compose() {
  printf '%s\n' "$1" > "$REPO/docker-compose.yml"
}

# Same PATH the subject sees. Confirms `docker` is the fake before any case runs.
resolved="$(env -i PATH="$SAFE_PATH" HOME="${HOME:-/tmp}" "$REAL_BASH" -c 'command -v docker')"
case "$resolved" in
  "$FAKE_BIN/docker"|"$FAKE_BIN/docker.exe") ;;
  *) fail "docker resolved to ${resolved:-nothing}" ;;
esac
: > "$LOG"
env -i PATH="$SAFE_PATH" HOME="${HOME:-/tmp}" "$REAL_BASH" -c 'docker preflight' >/dev/null
[ "$(cat "$LOG")" = "preflight" ] || fail 'fake docker did not record'

invoke() {
  local host="$1"
  shift
  : > "$LOG"
  : > "$WORK/out"
  : > "$WORK/err"
  local -a args=(env -i "PATH=$SAFE_PATH" "HOME=${HOME:-/tmp}")
  if [ "$host" != "-" ]; then
    args+=("DOCKER_HOST=$host")
  fi
  args+=("$REAL_BASH" "$REPO/scripts/db-docker.sh" "$@")
  set +e
  "${args[@]}" >"$WORK/out" 2>"$WORK/err"
  LAST_CODE=$?
  set -e
}

assert_refused() {
  local needle="$1"
  local calls
  [ "$LAST_CODE" -eq 2 ] || fail "exit $LAST_CODE"
  calls="$(call_count)"
  [ "$calls" -eq 0 ] || fail "docker calls $calls"
  grep -F -q "$needle" "$WORK/err" || fail "stderr missing $needle"
  if grep -F -q 'db-docker ok' "$WORK/out" "$WORK/err"; then
    fail 'guard printed success'
  fi
}

GOOD='services:
  db:
    image: pgvector/pgvector:pg15
    ports:
      - "127.0.0.1:54329:5432"'
BAD_IMAGE='services:
  db:
    image: postgres:16
    ports:
      - "127.0.0.1:54329:5432"'
BAD_PORT='services:
  db:
    image: pgvector/pgvector:pg15
    ports:
      - "127.0.0.1:54330:5432"'

echo 'case: DOCKER_HOST=tcp://x'
write_compose "$GOOD"
invoke 'tcp://x' up
assert_refused 'STOP: refusing non-local DOCKER_HOST'

echo 'case: compose image mismatch'
write_compose "$BAD_IMAGE"
invoke - up
assert_refused 'STOP: compose image is not pgvector/pgvector:pg15'

echo 'case: port mismatch'
write_compose "$BAD_PORT"
invoke - up
assert_refused 'STOP: compose host port is not 54329'

echo 'case: unknown subcommand'
write_compose "$GOOD"
invoke - nosuch
[ "$LAST_CODE" -eq 2 ] || fail "exit $LAST_CODE"
grep -F -q 'usage: scripts/db-docker.sh up|reset|down|inspect' "$WORK/err" || fail 'stderr missing usage'
[ "$(call_count)" -ge 1 ] || fail 'fake docker was not used for the readiness probe'
while IFS= read -r line; do
  [ "$line" = "info" ] || fail "unexpected docker call: $line"
done < "$LOG"
if grep -F -q 'db-docker ok' "$WORK/out" "$WORK/err"; then
  fail 'unknown subcommand printed success'
fi

echo 'db-docker.test.sh ok'
