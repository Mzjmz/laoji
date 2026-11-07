-- T70-02 title_asc 键集游标。只证明 SQL 语义，不证明 PostgREST / Supabase 的 or() 序列化。
-- 样本与 web/tests/db/kb-entries-collation.test.ts 的 25 个标题相同。
-- 谓词与 SupabaseEntriesRepo.listEntries 的 title_asc 相同：
--   user_id、deleted_at IS NULL、space_id，
--   title > 游标 OR (title = 游标 AND id > 游标 id)，
--   ORDER BY title, id，LIMIT 4。
-- 比较用 entry.title 自己的 collation，不改列 collation，不重建库。
-- 插入只在本事务里，脚本末尾 ROLLBACK。断言失败非零退出。
-- 不接入 scripts/db-docker.sh 或 run_empty_db.sh。
--
-- 前置：laoji-testdb 已把 5432 发布在 127.0.0.1:54329。不要启动、停止或重建容器。
-- 库用已有 public.entry 的那个（本机是 laoji_test）。在仓库根目录：
--   docker cp supabase/tests/title_asc_cursor.sql laoji-testdb:/tmp/title_asc_cursor.sql
--   docker exec laoji-testdb psql -U postgres -d laoji_test -v ON_ERROR_STOP=1 -f /tmp/title_asc_cursor.sql
-- stdin 亦可：psql -U postgres -d laoji_test -v ON_ERROR_STOP=1 -f -
-- 先确认 docker 端口绑定是 127.0.0.1:54329，拒绝其它主机。

\set ON_ERROR_STOP on
\pset pager off
\pset tuples_only on
\pset format unaligned

SET client_encoding TO 'UTF8';
BEGIN;
SET LOCAL statement_timeout = '30s';

CREATE TEMP TABLE t70_result (ok int NOT NULL, detail text NOT NULL);

DO $t70$
DECLARE
  v_user_a uuid := 'a7000002-0000-4000-8000-00000000000a';
  v_user_b uuid := 'b7000002-0000-4000-8000-00000000000b';
  v_space uuid := '57000002-0000-4000-8000-000000000001';
  v_cat uuid := 'c7000002-0000-4000-8000-000000000001';
  v_deleted uuid := 'd7000002-0000-4000-8000-0000000000de';
  v_other uuid := 'e7000002-0000-4000-8000-0000000000ee';
  v_titles text[] := ARRAY[
    'Apple','apple','APPLE','Banana','banana','Zebra','zebra',
    '0','1','2','02','10',
    '知识库','条目','中文','阿','八',
    'Ａ','ａ','Ａｐｐｌｅ','１２',
    'same','same','同名','同名'
  ];
  v_title text;
  v_prev text;
  v_i int := 0;
  v_id uuid;
  v_key text;
  v_cur uuid;
  v_pages int := 0;
  v_n int;
  v_paged uuid[] := ARRAY[]::uuid[];
  v_full uuid[] := ARRAY[]::uuid[];
  v_b uuid[] := ARRAY[]::uuid[];
  v_next uuid;
  v_order text := '';
  v_coll_ns text;
  v_coll text;
  v_sql text;
  v_provider text;
  v_det boolean;
  r record;
BEGIN
  IF inet_server_addr() IS NOT NULL
     AND host(inet_server_addr()) NOT IN ('127.0.0.1', '::1')
     AND host(inet_server_addr()) NOT LIKE '127.%' THEN
    RAISE EXCEPTION 'T70-02 refusing non-localhost %', inet_server_addr();
  END IF;

  SELECT n.nspname, c.collname, c.collprovider::text, c.collisdeterministic
    INTO v_coll_ns, v_coll, v_provider, v_det
    FROM pg_attribute a
    JOIN pg_class rel ON rel.oid = a.attrelid
    JOIN pg_namespace rn ON rn.oid = rel.relnamespace
    JOIN pg_collation c ON c.oid = a.attcollation
    JOIN pg_namespace n ON n.oid = c.collnamespace
   WHERE rn.nspname = 'public' AND rel.relname = 'entry'
     AND a.attname = 'title' AND a.attnum > 0 AND NOT a.attisdropped;
  IF v_coll IS NULL THEN
    RAISE EXCEPTION 'T70-02 entry.title collation missing';
  END IF;

  RAISE NOTICE 'T70-02 version=% database=% encoding=% datcollate=% datctype=%',
    current_setting('server_version'), current_database(),
    (SELECT pg_encoding_to_char(encoding) FROM pg_database WHERE datname = current_database()),
    (SELECT datcollate FROM pg_database WHERE datname = current_database()),
    (SELECT datctype FROM pg_database WHERE datname = current_database());
  RAISE NOTICE 'T70-02 entry.title collation=%.% provider=% deterministic=%',
    v_coll_ns, v_coll, v_provider, v_det;

  IF EXISTS (SELECT 1 FROM auth.users WHERE id IN (v_user_a, v_user_b))
     OR EXISTS (SELECT 1 FROM entry WHERE user_id IN (v_user_a, v_user_b)) THEN
    RAISE EXCEPTION 'T70-02 fixture ids already present';
  END IF;

  INSERT INTO auth.users (id, email) VALUES
    (v_user_a, 't70-02-a@example.com'),
    (v_user_b, 't70-02-b@example.com');
  INSERT INTO space (id, user_id, name, type) VALUES (v_space, v_user_a, '排序', 'custom');
  INSERT INTO category (id, space_id, user_id, name) VALUES (v_cat, v_space, v_user_a, '默认');

  FOREACH v_title IN ARRAY v_titles LOOP
    v_i := v_i + 1;
    v_id := ('a7000002-0000-4000-8000-' || lpad(v_i::text, 12, '0'))::uuid;
    INSERT INTO entry (id, user_id, space_id, category_id, title, key_points, tags, source_type, status)
    VALUES (v_id, v_user_a, v_space, v_cat, v_title, '[]', '{}', 'manual', 'draft');
  END LOOP;
  IF v_i <> 25 THEN
    RAISE EXCEPTION 'T70-02 inserted % titles, want 25', v_i;
  END IF;

  INSERT INTO entry (id, user_id, space_id, category_id, title, key_points, tags, source_type, status, deleted_at)
  VALUES (v_deleted, v_user_a, v_space, v_cat, 'Banana', '[]', '{}', 'manual', 'draft', now());
  INSERT INTO entry (id, user_id, space_id, category_id, title, key_points, tags, source_type, status)
  VALUES (v_other, v_user_b, v_space, v_cat, '中文', '[]', '{}', 'manual', 'draft');

  v_sql := format($q$
    SELECT id, title FROM entry
     WHERE user_id = $1 AND space_id = $2 AND deleted_at IS NULL
       AND ($3::text IS NULL
            OR title > $3::text COLLATE %1$I.%2$I
            OR (title = $3::text COLLATE %1$I.%2$I AND id > $4))
     ORDER BY title COLLATE %1$I.%2$I ASC, id ASC
     LIMIT $5
  $q$, v_coll_ns, v_coll);

  v_key := NULL;
  v_cur := NULL;
  LOOP
    IF v_pages >= 40 THEN
      RAISE EXCEPTION 'T70-02 page cap';
    END IF;
    v_pages := v_pages + 1;
    v_n := 0;
    FOR r IN EXECUTE v_sql USING v_user_a, v_space, v_key, v_cur, 4 LOOP
      v_n := v_n + 1;
      v_paged := v_paged || r.id;
      v_key := r.title;
      v_cur := r.id;
    END LOOP;
    EXIT WHEN v_n < 4;
  END LOOP;

  EXECUTE format(
    'SELECT COALESCE(array_agg(id ORDER BY title COLLATE %1$I.%2$I ASC, id ASC), ARRAY[]::uuid[])
       FROM entry WHERE user_id = $1 AND space_id = $2 AND deleted_at IS NULL',
    v_coll_ns, v_coll
  ) USING v_user_a, v_space INTO v_full;

  IF cardinality(v_paged) <> 25 OR cardinality(v_full) <> 25 THEN
    RAISE EXCEPTION 'T70-02 count paged=% full=% want 25', cardinality(v_paged), cardinality(v_full);
  END IF;
  IF (SELECT count(DISTINCT x) FROM unnest(v_paged) AS x) <> 25 THEN
    RAISE EXCEPTION 'T70-02 duplicate ids in pages';
  END IF;
  IF v_paged IS DISTINCT FROM v_full THEN
    RAISE EXCEPTION 'T70-02 page order <> full order';
  END IF;
  IF v_pages <> 7 THEN
    RAISE EXCEPTION 'T70-02 pages=% want 7', v_pages;
  END IF;
  IF v_deleted = ANY(v_full) OR v_other = ANY(v_full) THEN
    RAISE EXCEPTION 'T70-02 soft-delete or other user leaked into title_asc';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM entry WHERE id = v_deleted AND user_id = v_user_a AND deleted_at IS NOT NULL
  ) OR (SELECT count(*) FROM entry WHERE user_id = v_user_a) <> 26 THEN
    RAISE EXCEPTION 'T70-02 soft-deleted row was not stored';
  END IF;

  FOR v_i IN 1 .. 24 LOOP
    SELECT title, id INTO v_key, v_cur FROM entry WHERE id = v_full[v_i];
    v_next := NULL;
    FOR r IN EXECUTE v_sql USING v_user_a, v_space, v_key, v_cur, 1 LOOP
      v_next := r.id;
    END LOOP;
    IF v_next IS DISTINCT FROM v_full[v_i + 1] THEN
      RAISE EXCEPTION 'T70-02 cursor after % got % want %', v_full[v_i], v_next, v_full[v_i + 1];
    END IF;
  END LOOP;

  FOR v_i IN 2 .. 25 LOOP
    SELECT title INTO v_title FROM entry WHERE id = v_full[v_i];
    SELECT title INTO v_prev FROM entry WHERE id = v_full[v_i - 1];
    IF v_title = v_prev AND NOT (v_full[v_i] > v_full[v_i - 1]) THEN
      RAISE EXCEPTION 'T70-02 equal title id order at %', v_i;
    END IF;
    v_order := v_order || CASE WHEN v_order = '' THEN '' ELSE ' | ' END || v_prev;
  END LOOP;
  v_order := v_order || ' | ' || v_title;

  EXECUTE format(
    'SELECT COALESCE(array_agg(id ORDER BY title COLLATE %1$I.%2$I ASC, id ASC), ARRAY[]::uuid[])
       FROM entry WHERE user_id = $1 AND space_id = $2 AND deleted_at IS NULL',
    v_coll_ns, v_coll
  ) USING v_user_b, v_space INTO v_b;
  IF v_b IS DISTINCT FROM ARRAY[v_other]::uuid[] THEN
    RAISE EXCEPTION 'T70-02 user B list is not exactly the other-user row';
  END IF;

  RAISE NOTICE 'T70-02 order=%', v_order;
  RAISE NOTICE 'T70-02 PASS pages=% count=25 rollback=pending', v_pages;
  INSERT INTO t70_result VALUES (1, 'pass');
EXCEPTION WHEN OTHERS THEN
  INSERT INTO t70_result VALUES (0, replace(SQLERRM, E'\n', ' '));
  RAISE NOTICE 'T70-02 FAIL: %', SQLERRM;
END
$t70$;

SELECT ok AS t70_ok, detail AS t70_detail FROM t70_result
\gset

ROLLBACK;

\echo t70_ok=:t70_ok detail=:'t70_detail'
\if :t70_ok
\else
DO $$ BEGIN RAISE EXCEPTION 'T70-02 assertion failed'; END $$;
\endif
\echo T70-02 rolled back
