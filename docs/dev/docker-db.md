# 本地 Docker Postgres

只用于本机测试。根目录 `docker-compose.yml` 启动 `pgvector/pgvector:pg15`，端口绑在 `127.0.0.1:54329`。账号 `postgres` / `postgres` 只给这个本地库，不能拿到别的环境用。

`scripts/db-docker.sh` 只操作本仓库这份 compose（忽略调用方的 `COMPOSE_FILE` 和 `COMPOSE_PROJECT_NAME`，拒绝非本机 `DOCKER_HOST`）。它不连别的库，也不对新库写迁移。容器里的 `psql` 跑 `supabase/tests/run_empty_db.sh`：先删掉并重建 `be1test`，再执行 `supabase_stub.sql`，按文件名顺序重放 `supabase/migrations/` 里实际存在的 `0001` 到最新，没有 `pg_cron` 时用脚本里的 cron 桩，然后跑冒烟。不新增迁移文件。

## 命令

在仓库根目录：

```bash
docker compose up -d && (cd web && pnpm test:db)
```

`web` 目录里的 `pnpm test:db` 只调用 `../scripts/db-docker.sh up`（仓库根目录不加 package.json）。再跑一遍应当同样通过（先删 `be1test` 再重放）。

| 命令 | 作用 |
|---|---|
| `bash scripts/db-docker.sh up` | 启动数据库，灌入 stub 和已有迁移，跑冒烟 |
| `bash scripts/db-docker.sh reset` | 删掉本项目的数据卷后执行 up |
| `bash scripts/db-docker.sh down` | 停掉本项目的容器，保留数据卷 |
| `bash scripts/db-docker.sh inspect` | 在已经监听 `127.0.0.1:54329` 的本机库上执行 `scripts/ops/inspect.sql`。不启动容器，不重放迁移 |

`inspect` 要求容器已经在跑。没有这只容器时不要为了巡检去执行 `up` 或 `reset`。

## SQL 与 Supabase HTTP

`pnpm test:db` 只跑上面的 Docker SQL，不是 `web/tests/db` 通过。日常 `pnpm test` 仍在没有本机 URL 时跳过 `tests/db`。

| 通道 | 命令 | 覆盖 |
|---|---|---|
| SQL | `node scripts/ops/db-lane.mjs --sql` | 只认 `127.0.0.1:54329` 的只读连通。覆盖 laoji-testdb。不覆盖 Auth、PostgREST、Storage |
| Auth | `node scripts/ops/db-lane.mjs --http` | 本机 API `127.0.0.1:55321` 的 `GET /auth/v1/health` |
| PostgREST | 同上 | `GET /rest/v1/` |
| Storage | 同上 | `GET /storage/v1/status` |

`--http` 缺 `SUPABASE_URL`、anon 或 service 密钥，或这三项不可达，退出非 0。`54329`、`5432`、`55322` 是 Postgres 端口，不能当作 `SUPABASE_URL`。只有 laoji-testdb 时，`--sql` 写「HTTP 适配器未验证：缺 Auth/PostgREST/Storage」，不写 tests/db 全通过。密钥不打印。不启动容器，不写库。

`run_empty_db.sh` 在未设置 `PSQL_URL` 时仍用 `sudo -u postgres`（库名 `be1test`）。设置时只接受主机为 `127.0.0.1` 或 `localhost` 的 `postgresql://` URI，URI 要带维护库名（本容器用 `/postgres`）。

宿主机要用客户端连：`postgresql://postgres:postgres@127.0.0.1:54329/be1test`。测覆盖值时把 `system_config.app_env` 设成 `dev`（见 `docs/ops/环境配置.md`）。空库重放后的缺省值仍是迁移种下的 `production`。
