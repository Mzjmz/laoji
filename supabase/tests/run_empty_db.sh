#!/usr/bin/env bash
# BE-1/BE-3：空库重放迁移 0001–0006、0008 + 幂等重放 0006 + 冒烟断言。需本机 Postgres 17 + pgvector；0007(pg_cron) 仅在 Supabase 验证。
set -euo pipefail
D="$(cd "$(dirname "$0")" && pwd)"; M="$D/../migrations"; DB=be1test
PSQL=(sudo -u postgres psql -q -X -v ON_ERROR_STOP=1 -d "$DB")
sudo -u postgres dropdb --if-exists "$DB"; sudo -u postgres createdb "$DB"
"${PSQL[@]}" -f "$D/supabase_stub.sql"
for f in "$M"/000[1-6]_*.sql; do echo "apply $(basename "$f")"; "${PSQL[@]}" -f "$f" 2>&1 | { grep -v NOTICE || true; }; done
echo "re-apply 0006（幂等检查）"; "${PSQL[@]}" -f "$M"/0006_*.sql 2>&1 | { grep -v NOTICE || true; }
for f in "$M"/0008_*.sql; do echo "apply $(basename "$f")"; "${PSQL[@]}" -f "$f" 2>&1 | { grep -v NOTICE || true; }; done
"${PSQL[@]}" -f "$D/smoke_be1.sql"
"${PSQL[@]}" -f "$D/smoke_0008.sql"
