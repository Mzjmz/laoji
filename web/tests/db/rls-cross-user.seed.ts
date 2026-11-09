/** L1 播种：超级用户在本机 55322 执行。给 A 的每张用户表插一行，并给出试探载荷。 */

export const SEED_FN = `
create function pg_temp.l1_seed(p_uid uuid, p_email text) returns jsonb
language plpgsql set search_path = pg_temp, public as $fn$
declare
  targets text[]; pending text[]; work text[]; tbl text; own text; last_err text := '';
  rel oid; col record; cols text[] := '{}'; vals text[] := '{}'; expr text; item text;
  ref_schema text; ref_table text; ref_id text; stem text; minlen int; maxlen int; txt text;
  enum_label text; fmts jsonb; payload jsonb; intrude jsonb; patch jsonb; seed_snap text;
  snap text; n int; rls boolean; out jsonb := '[]'::jsonb; round int := 0; progressed boolean;
  ikey text; ins_cols text; ins_vals text; cur text; alt text; varied boolean; icol text;
  idx record; typ text; def text;
begin
  create temp table if not exists l1_ids (src text primary key, id text not null) on commit drop;
  select array_agg(c.relname order by c.relname) into targets
  from pg_class c join pg_namespace ns on ns.oid = c.relnamespace
  where ns.nspname = 'public' and c.relkind = 'r' and (
    exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'user_id' and not a.attisdropped)
    or exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname
      and (coalesce(p.qual, '') || coalesce(p.with_check, '')) ilike '%auth.uid%'));
  if targets is null then raise exception 'no user-owned tables'; end if;
  pending := targets;
  while cardinality(pending) > 0 and round < 40 loop
    round := round + 1; progressed := false; work := pending;
    foreach tbl in array work loop
      begin
        rel := to_regclass('public.' || quote_ident(tbl));
        if exists (select 1 from pg_attribute a where a.attrelid = rel and a.attname = 'user_id' and not a.attisdropped) then
          own := 'user_id';
        else
          select (regexp_match(coalesce(p.qual, '') || coalesce(p.with_check, ''),
            '([a-z_][a-z0-9_]*)[[:space:]]*=[[:space:]]*auth[.]uid'))[1] into own
          from pg_policies p where p.schemaname = 'public' and p.tablename = tbl
            and (coalesce(p.qual, '') || coalesce(p.with_check, '')) ilike '%auth.uid%' limit 1;
        end if;
        if own is null then raise exception 'fatal no owner %', tbl; end if;
        cols := '{}'; vals := '{}'; fmts := '{}'::jsonb;
        for col in
          select a.attname as name, t.typname as typname, t.typcategory::text as typcat, t.typtype::text as typtype,
            a.atttypid as typid, a.attnotnull as notnull, a.attgenerated::text as generated,
            a.attidentity::text as identity, a.atthasdef as hasdef, format_type(a.atttypid, a.atttypmod) as fmt
          from pg_attribute a join pg_type t on t.oid = a.atttypid
          where a.attrelid = rel and a.attnum > 0 and not a.attisdropped order by a.attnum
        loop
          if col.generated <> '' or col.identity <> '' then continue; end if;
          select max((regexp_match(pg_get_constraintdef(c.oid),
            'char_length[(][[:space:]]*' || col.name || '[[:space:]]*[)][[:space:]]*>=[[:space:]]*([0-9]+)'))[1]::int)
            into minlen from pg_constraint c where c.conrelid = rel and c.contype = 'c';
          expr := null;
          if col.name = own or (tbl = 'profile' and col.name = 'email') or (col.notnull and not col.hasdef) or coalesce(minlen, 0) > 0 then
            if col.name = own then expr := quote_literal(p_uid::text) || '::uuid';
            elsif tbl = 'profile' and col.name = 'email' then expr := quote_literal(p_email);
            elsif col.typname = 'uuid' then
              ref_schema := null; ref_table := null;
              select dn.nspname, dst.relname into ref_schema, ref_table
              from pg_constraint c join pg_class src on src.oid = c.conrelid join pg_class dst on dst.oid = c.confrelid
              join pg_namespace dn on dn.oid = dst.relnamespace
              join lateral unnest(c.conkey, c.confkey) as u(sa, da) on true
              join pg_attribute af on af.attrelid = src.oid and af.attnum = u.sa
              where c.contype = 'f' and src.oid = rel and af.attname = col.name limit 1;
              if ref_schema = 'auth' then expr := quote_literal(p_uid::text) || '::uuid';
              elsif ref_table is not null then
                select id into ref_id from l1_ids where l1_ids.src = ref_table;
                if ref_id is null then raise exception 'pending % %', tbl, col.name; end if;
                expr := quote_literal(ref_id) || '::uuid';
              else
                stem := regexp_replace(col.name, '_id$', '');
                if stem <> col.name and stem = any(targets) then
                  select id into ref_id from l1_ids where l1_ids.src = stem;
                  if ref_id is null then raise exception 'pending % %', tbl, col.name; end if;
                  expr := quote_literal(ref_id) || '::uuid';
                else expr := 'gen_random_uuid()'; end if;
              end if;
            elsif col.typname in ('int2', 'int4', 'int8') then expr := '1';
            elsif col.typname = 'bool' then expr := 'false';
            elsif col.typname in ('jsonb', 'json') then expr := quote_literal('{}') || '::' || col.typname;
            elsif col.typname = 'date' then expr := '(current_date)';
            elsif col.typname = 'timestamptz' then expr := 'now()';
            elsif col.typname = 'vector' then expr := quote_literal('[0,0,0]') || '::vector';
            elsif col.typname = 'numeric' then expr := '0';
            elsif col.typname = 'inet' then expr := quote_literal('127.0.0.1') || '::inet';
            elsif col.typcat = 'A' then expr := quote_literal('{}') || '::' || col.fmt;
            elsif col.typtype = 'e' then
              select e.enumlabel into enum_label from pg_enum e where e.enumtypid = col.typid order by e.enumsortorder limit 1;
              if enum_label is null then raise exception 'fatal enum % %', tbl, col.name; end if;
              expr := quote_literal(enum_label) || '::' || quote_ident(col.typname);
            elsif col.typcat = 'S' then
              item := null;
              for def in select pg_get_constraintdef(c.oid) from pg_constraint c where c.conrelid = rel and c.contype = 'c' loop
                if def ~* ('(^|[^a-z0-9_])' || col.name || '[[:space:]]*=[[:space:]]*any[[:space:]]*[(]') then
                  item := (regexp_match(def, '''([^'']+)'''))[1]; exit;
                end if;
              end loop;
              if item is not null then txt := item;
              else
                txt := 'l1rls';
                if coalesce(minlen, 0) > char_length(txt) then txt := repeat('l', minlen); end if;
                select max((regexp_match(pg_get_constraintdef(c.oid),
                  'char_length[(][[:space:]]*' || col.name || '[[:space:]]*[)][[:space:]]*<=[[:space:]]*([0-9]+)'))[1]::int)
                  into maxlen from pg_constraint c where c.conrelid = rel and c.contype = 'c';
                if maxlen is not null and char_length(txt) > maxlen then txt := repeat('l', greatest(maxlen, 1)); end if;
              end if;
              expr := quote_literal(txt);
            else raise exception 'fatal type % % %', tbl, col.name, col.typname; end if;
            cols := cols || col.name; vals := vals || expr; fmts := fmts || jsonb_build_object(col.name, col.fmt);
          end if;
        end loop;
        execute format('insert into %I (%s) values (%s) returning to_jsonb(%I.*)::text', tbl,
          (select string_agg(quote_ident(x), ', ') from unnest(cols) x),
          (select string_agg(x, ', ') from unnest(vals) x), tbl) into seed_snap;
        if (seed_snap::jsonb) ? 'id' then
          insert into l1_ids (src, id) values (tbl, seed_snap::jsonb->>'id') on conflict (src) do update set id = excluded.id;
        end if;
        execute format('select to_jsonb(s) from (select %s) s',
          (select string_agg(format('%s as %I', v, c), ', ') from unnest(cols, vals) as u(c, v))) into payload;
        intrude := payload;
        for idx in select i.indkey as indkey from pg_index i where i.indrelid = rel and i.indisunique loop
          varied := false;
          for icol in
            select a.attname from unnest(idx.indkey) with ordinality as uk(attnum, ord)
            join pg_attribute a on a.attrelid = rel and a.attnum = uk.attnum order by uk.ord
          loop
            if varied or icol = own or not (intrude ? icol) then continue; end if;
            if exists (
              select 1 from pg_constraint c join lateral unnest(c.conkey) as u(att) on true
              join pg_attribute af on af.attrelid = c.conrelid and af.attnum = u.att
              where c.contype = 'f' and c.conrelid = rel and af.attname = icol
            ) then continue; end if;
            cur := intrude->>icol; alt := null; typ := fmts->>icol;
            for def in select pg_get_constraintdef(c.oid) from pg_constraint c where c.conrelid = rel and c.contype = 'c' loop
              if def ~* ('(^|[^a-z0-9_])' || icol || '[[:space:]]*=[[:space:]]*any[[:space:]]*[(]') then
                for item in select (regexp_matches(def, '''([^'']+)''', 'g'))[1] loop
                  if item is distinct from cur then alt := item; exit; end if;
                end loop;
              end if;
              exit when alt is not null;
            end loop;
            if alt is null and typ in ('integer', 'smallint', 'bigint') then alt := ((coalesce(cur, '0'))::int + 1)::text; end if;
            if alt is null and typ = 'date' then alt := '2099-01-01'; end if;
            if alt is null and typ in ('text', 'character varying') then
              alt := case when icol = 'email' then 'l1rls-x-' || gen_random_uuid()::text || '@example.com' else coalesce(cur, 'l1rls') || 'x' end;
            end if;
            if alt is not null and alt is distinct from cur then
              if typ in ('integer', 'smallint', 'bigint') then intrude := jsonb_set(intrude, array[icol], to_jsonb(alt::bigint));
              elsif typ = 'boolean' then intrude := jsonb_set(intrude, array[icol], to_jsonb(alt::boolean));
              else intrude := jsonb_set(intrude, array[icol], to_jsonb(alt)); end if;
              varied := true;
            end if;
          end loop;
        end loop;
        ins_cols := ''; ins_vals := '';
        for ikey in select jsonb_object_keys(intrude) loop
          if ins_cols <> '' then ins_cols := ins_cols || ', '; ins_vals := ins_vals || ', '; end if;
          ins_cols := ins_cols || quote_ident(ikey);
          ins_vals := ins_vals || format('(%L)::%s', intrude->>ikey, fmts->>ikey);
        end loop;
        begin
          execute format('insert into %I (%s) values (%s)', tbl, ins_cols, ins_vals);
        exception when unique_violation then
          if tbl <> 'profile' then raise exception 'fatal intrude % %', tbl, sqlerrm; end if;
        end;
        execute format('delete from %I t where t.%I = %L::uuid and to_jsonb(t)::text is distinct from %L',
          tbl, own, p_uid::text, seed_snap);
        execute format('select count(*)::int, coalesce(string_agg(to_jsonb(t)::text, %L order by to_jsonb(t)::text), %L) from %I t where t.%I = %L::uuid',
          '|', '', tbl, own, p_uid::text) into n, snap;
        if n <> 1 then raise exception 'fatal count % %', tbl, n; end if;
        patch := null;
        for col in
          select a.attname as name, format_type(a.atttypid, a.atttypmod) as fmt, t.typname as typname
          from pg_attribute a join pg_type t on t.oid = a.atttypid
          where a.attrelid = rel and a.attnum > 0 and not a.attisdropped and a.attgenerated::text = ''
          order by a.attnum
        loop
          if patch is not null or col.name = own then continue; end if;
          if exists (select 1 from pg_index i join unnest(i.indkey) uk(attnum) on true
            join pg_attribute a on a.attrelid = i.indrelid and a.attnum = uk.attnum
            where i.indrelid = rel and i.indisprimary and a.attname = col.name) then continue; end if;
          if exists (select 1 from pg_constraint c where c.conrelid = rel and c.contype = 'c'
            and pg_get_constraintdef(c.oid) ~* ('(^|[^a-z0-9_])' || col.name || '([^a-z0-9_]|$)')) then continue; end if;
          if col.typname = 'bool' then patch := jsonb_build_object(col.name, not coalesce((snap::jsonb->>col.name)::boolean, false));
          elsif col.typname in ('int2', 'int4', 'int8') then patch := jsonb_build_object(col.name, coalesce((snap::jsonb->>col.name)::int, 0) + 1);
          elsif col.typname = 'text' then patch := jsonb_build_object(col.name, 'l1rlsy');
          elsif col.typname = 'timestamptz' then patch := jsonb_build_object(col.name, '2000-01-01T00:00:00Z');
          end if;
        end loop;
        if patch is null then raise exception 'fatal patch %', tbl; end if;
        select c.relrowsecurity into rls from pg_class c where c.oid = rel;
        out := out || jsonb_build_array(jsonb_build_object(
          'table', tbl, 'owner', own, 'rls', rls, 'intrude', intrude, 'patch', patch, 'snapshot', snap));
        pending := array_remove(pending, tbl); progressed := true;
      exception when others then
        if sqlerrm like 'pending%' or sqlstate = '23503' then last_err := tbl || ' ' || sqlstate || ' ' || sqlerrm;
        else raise exception '%', tbl || ' ' || sqlstate || ' ' || sqlerrm; end if;
      end;
    end loop;
    if not progressed then raise exception '%', 'unresolved ' || array_to_string(pending, ',') || ' ' || last_err; end if;
  end loop;
  return out;
end; $fn$;
`;
