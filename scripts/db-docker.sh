#!/usr/bin/env bash
# Local compose Postgres only: start the repo db, then run_empty_db.sh.
# up      — compose up, supabase_stub, migrations 0001..latest, smoke
# reset   — drop this project's volume, then up
# down    — stop this project's containers (keep the volume)
# inspect — run scripts/ops/inspect.sql on the db already published on 127.0.0.1:54329
#           Does not compose up, down, or replay migrations.
# Never reads COMPOSE_FILE / a remote DOCKER_HOST. Never targets another project.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SERVICE=db
HOST_PORT=54329
IMAGE=pgvector/pgvector:pg15
# TCP inside the container. The host mapping is 127.0.0.1:54329.
PSQL_URL="postgresql://postgres:postgres@127.0.0.1:5432/postgres?sslmode=disable"

if [ -n "${DOCKER_HOST:-}" ]; then
  case "$DOCKER_HOST" in
    unix:*|npipe:*|npipe://*) ;;
    *) echo "STOP: refusing non-local DOCKER_HOST" >&2; exit 2 ;;
  esac
fi

# Ignore a caller-supplied compose file or project so this cannot drive another stack.
unset COMPOSE_FILE COMPOSE_PROJECT_NAME COMPOSE_PROFILES COMPOSE_PATH_SEPARATOR
# Git Bash must not rewrite the in-container path /workspace/...
export MSYS2_ARG_CONV_EXCL='/workspace'

cd "$ROOT"
[ -f docker-compose.yml ] || { echo "STOP: missing docker-compose.yml" >&2; exit 2; }
grep -q "image: ${IMAGE}" docker-compose.yml || { echo "STOP: compose image is not ${IMAGE}" >&2; exit 2; }
grep -q "${HOST_PORT}:5432" docker-compose.yml || { echo "STOP: compose host port is not ${HOST_PORT}" >&2; exit 2; }

# docker.exe does not understand a WSL path. cygpath covers Git Bash.
host_path() {
  local p="$1" drive rest
  if command -v cygpath >/dev/null 2>&1; then
    cygpath -m "$p"
    return
  fi
  case "$p" in
    /mnt/host/[a-zA-Z]/*)
      drive="${p:10:1}"; rest="${p:12}" ;;
    /mnt/[a-zA-Z]/*)
      drive="${p:5:1}"; rest="${p:7}" ;;
    *)
      printf '%s\n' "$p"
      return ;;
  esac
  printf '%s:/%s\n' "${drive^^}" "$rest"
}

DOCKER=(docker)
docker_ok() { "${DOCKER[@]}" info >/dev/null 2>&1; }
if ! docker_ok; then
  for candidate in \
    "/mnt/host/c/Program Files/Docker/Docker/resources/bin/docker.exe" \
    "/mnt/c/Program Files/Docker/Docker/resources/bin/docker.exe"
  do
    if [ -f "$candidate" ]; then
      DOCKER=("$candidate")
      break
    fi
  done
fi
if ! docker_ok; then
  echo "STOP: local docker is not running" >&2
  exit 1
fi

compose() {
  if [[ "${DOCKER[0]}" == *.exe ]]; then
    local win
    win="$(host_path "$ROOT")"
    "${DOCKER[@]}" compose --project-directory "$win" -f "$win/docker-compose.yml" "$@"
  else
    "${DOCKER[@]}" compose --project-directory "$ROOT" -f "$ROOT/docker-compose.yml" "$@"
  fi
}

assert_local_db() {
  local cid image ports svc
  local -a ids=()
  local line
  while IFS= read -r line; do
    line="${line//$'\r'/}"
    [ -n "$line" ] && ids+=("$line")
  done < <(compose ps -q "$SERVICE")
  if [ "${#ids[@]}" -ne 1 ]; then
    echo "STOP: expected one ${SERVICE} container, found ${#ids[@]}" >&2
    exit 2
  fi
  cid="${ids[0]}"
  image="$("${DOCKER[@]}" inspect -f '{{.Config.Image}}' "$cid")"
  if [ "$image" != "$IMAGE" ]; then
    echo "STOP: container image is ${image}" >&2
    exit 2
  fi
  svc="$("${DOCKER[@]}" inspect -f '{{index .Config.Labels "com.docker.compose.service"}}' "$cid")"
  if [ "$svc" != "$SERVICE" ]; then
    echo "STOP: container service is ${svc}" >&2
    exit 2
  fi
  ports="$("${DOCKER[@]}" inspect -f '{{json .NetworkSettings.Ports}}' "$cid")"
  case "$ports" in
    *"\"HostPort\":\"${HOST_PORT}\""*) ;;
    *) echo "STOP: container is not published on ${HOST_PORT}" >&2; echo "$ports" >&2; exit 2 ;;
  esac
}

wait_ready() {
  local i=0
  while [ "$i" -lt 60 ]; do
    if compose exec -T "$SERVICE" pg_isready -U postgres -d postgres >/dev/null 2>&1; then
      return 0
    fi
    i=$((i + 1))
    sleep 1
  done
  echo "STOP: postgres did not become ready" >&2
  exit 1
}

replay() {
  wait_ready
  assert_local_db
  echo "db-docker: stub, migrations, smoke"
  compose exec -T -e PSQL_URL="$PSQL_URL" "$SERVICE" \
    bash /workspace/supabase/tests/run_empty_db.sh
}

up() {
  echo "db-docker: compose up (${IMAGE} on 127.0.0.1:${HOST_PORT})"
  compose up -d
  replay
}

# Read-only. Refuses to start a container or create a database.
inspect() {
  local sql="$ROOT/scripts/ops/inspect.sql"
  local first cid ports db has found out status line ro_ok
  local -a ids=() hits=() dbs=()
  [ -f "$sql" ] || { echo "STOP: missing scripts/ops/inspect.sql" >&2; exit 2; }
  IFS= read -r first < "$sql" || first=""
  first="${first//$'\r'/}"
  if [ "$first" != "set default_transaction_read_only = on;" ]; then
    echo "STOP: inspect.sql must start read-only" >&2
    exit 2
  fi
  while IFS= read -r line; do
    line="${line//$'\r'/}"
    [ -n "$line" ] && ids+=("$line")
  done < <("${DOCKER[@]}" ps -q --filter "ancestor=${IMAGE}")
  for cid in "${ids[@]}"; do
    ports="$("${DOCKER[@]}" inspect -f '{{json .NetworkSettings.Ports}}' "$cid")"
    case "$ports" in
      *'"HostIp":"127.0.0.1"'*'"HostPort":"'"${HOST_PORT}"'"'*) hits+=("$cid") ;;
    esac
  done
  if [ "${#hits[@]}" -ne 1 ]; then
    echo "STOP: expected one local ${IMAGE} on 127.0.0.1:${HOST_PORT}, found ${#hits[@]}" >&2
    exit 2
  fi
  cid="${hits[0]}"
  while IFS= read -r line; do
    line="${line//$'\r'/}"
    case "$line" in
      ""|*[!A-Za-z0-9_]*) ;;
      *) dbs+=("$line") ;;
    esac
  done < <("${DOCKER[@]}" exec "$cid" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -tAc "select datname from pg_database where datistemplate = false order by case when datname = 'be1test' then 0 else 1 end, datname")
  found=""
  for db in "${dbs[@]}"; do
    has="$("${DOCKER[@]}" exec "$cid" psql -U postgres -d "$db" -v ON_ERROR_STOP=1 -tAc "select case when to_regclass('public.upload_file') is null then 'no' else 'yes' end")"
    has="${has//$'\r'/}"
    has="${has//[[:space:]]/}"
    if [ "$has" = "yes" ]; then
      found="$db"
      break
    fi
  done
  if [ -z "$found" ]; then
    echo "STOP: no local database has public.upload_file" >&2
    exit 2
  fi
  echo "db-docker: inspect ${found} (read-only, no migrate)"
  set +e
  out="$("${DOCKER[@]}" exec -i "$cid" psql -U postgres -d "$found" -v ON_ERROR_STOP=1 -f - < "$sql" 2>&1)"
  status=$?
  set -e
  printf '%s\n' "$out"
  if [ "$status" -ne 0 ]; then
    exit "$status"
  fi
  ro_ok=0
  while IFS= read -r line || [ -n "$line" ]; do
    line="${line//$'\r'/}"
    line="${line#"${line%%[![:space:]]*}"}"
    line="${line%"${line##*[![:space:]]}"}"
    if [ "$line" = "on" ]; then
      ro_ok=1
    fi
  done <<< "$out"
  if [ "$ro_ok" -ne 1 ]; then
    echo "STOP: transaction_read_only did not report on" >&2
    exit 2
  fi
}

case "${1:-}" in
  up) up ;;
  reset)
    echo "db-docker: compose down -v (this project only)"
    compose down -v
    up
    ;;
  down)
    echo "db-docker: compose down (this project only)"
    compose down
    ;;
  inspect) inspect ;;
  *)
    echo "usage: scripts/db-docker.sh up|reset|down|inspect" >&2
    exit 2
    ;;
esac
echo "db-docker ok"
