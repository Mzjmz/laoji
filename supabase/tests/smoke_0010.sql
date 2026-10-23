-- L1-0010 冒烟：avatars 私有桶（2MB，jpeg/png）+ 本人只读；upload_file avatar 约束；profile.avatar_file_id。任一失败即 ERROR 退出。
\set ON_ERROR_STOP 1

do $$
declare b record;
begin
  select * into b from storage.buckets where id = 'avatars';
  if not found then raise exception 'ASSERT avatars 桶不存在'; end if;
  if b.public then raise exception 'ASSERT avatars 必须私有'; end if;
  if b.file_size_limit is distinct from 2097152 then raise exception 'ASSERT avatars 大小上限应为 2MB'; end if;
  if b.allowed_mime_types is distinct from array['image/jpeg','image/png'] then
    raise exception 'ASSERT avatars MIME 白名单不对: %', b.allowed_mime_types; end if;
  if (select count(*) from pg_policies where schemaname='storage' and tablename='objects' and policyname like 'avatars_%') <> 1
     or not exists (select 1 from pg_policies where schemaname='storage' and tablename='objects'
                    and policyname='avatars_owner_select' and cmd='SELECT') then
    raise exception 'ASSERT avatars 只应有 1 条 select 策略'; end if;
  if (select count(*) from pg_constraint where conrelid='public.upload_file'::regclass
        and conname in ('upload_file_purpose_check','upload_file_mime_check')) <> 2 then
    raise exception 'ASSERT upload_file 约束名不对（purpose/mime 各 1 条）'; end if;
  if (select count(*) from pg_constraint where conrelid='public.upload_file'::regclass and contype='c'
        and pg_get_constraintdef(oid) like '%purpose%' and conname not in ('upload_file_purpose_check','upload_file_redact_chk')) <> 0 then
    raise exception 'ASSERT upload_file 残留旧 purpose 约束'; end if;
end $$;

-- 准备（service 身份）：U1、U2 用户与头像对象、U1 在 uploads 的文件
insert into auth.users (id) values
  ('11111111-1111-1111-1111-111111111111'), ('22222222-2222-2222-2222-222222222222')
on conflict do nothing;
insert into storage.objects (bucket_id, name) values
  ('avatars', '11111111-1111-1111-1111-111111111111/a.png'),
  ('avatars', '22222222-2222-2222-2222-222222222222/b.png'),
  ('uploads', '11111111-1111-1111-1111-111111111111/doc.pdf');

-- upload_file：avatar + jpeg/png 可写；其它图片 MIME、未知 purpose 仍被拒
do $$
declare fid uuid; pid uuid := '11111111-1111-1111-1111-111111111111';
begin
  insert into upload_file (user_id, purpose, filename, mime, size, storage_key)
    values (pid, 'avatar', 'a.png', 'image/png', 1000, pid::text || '/a.png') returning id into fid;
  insert into upload_file (user_id, purpose, filename, mime, size, storage_key)
    values (pid, 'avatar', 'a.jpg', 'image/jpeg', 1000, pid::text || '/a.jpg');
  begin
    insert into upload_file (user_id, purpose, filename, mime, size, storage_key)
      values (pid, 'avatar', 'a.webp', 'image/webp', 1000, pid::text || '/a.webp');
    raise exception 'ASSERT upload_file 不应接受 image/webp';
  exception when check_violation then null; end;
  begin
    insert into upload_file (user_id, purpose, filename, mime, size, storage_key)
      values (pid, 'banner', 'a.png', 'image/png', 1000, pid::text || '/b.png');
    raise exception 'ASSERT upload_file 不应接受未知 purpose';
  exception when check_violation then null; end;
  -- 旧值仍可用
  insert into upload_file (user_id, purpose, filename, mime, size, storage_key)
    values (pid, 'entry', 'n.md', 'text/markdown', 10, pid::text || '/n.md');

  -- profile.avatar_file_id：外键 + on delete set null
  if not exists (select 1 from information_schema.columns where table_schema='public'
                 and table_name='profile' and column_name='avatar_file_id' and data_type='uuid') then
    raise exception 'ASSERT profile.avatar_file_id 缺失'; end if;
  insert into profile (id, email, agreed_terms_version, agreed_at, avatar_file_id)
    values (pid, 'a10@example.test', 'v1', now(), fid)
    on conflict (id) do update set avatar_file_id = excluded.avatar_file_id;
  begin
    update profile set avatar_file_id = gen_random_uuid() where id = pid;
    raise exception 'ASSERT avatar_file_id 应有外键';
  exception when foreign_key_violation then null; end;
  delete from upload_file where id = fid;
  if (select avatar_file_id from profile where id = pid) is not null then
    raise exception 'ASSERT 删除文件后 avatar_file_id 应置空'; end if;
end $$;

set role authenticated;
do $$
declare n int;
begin
  perform set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', true);
  select count(*) into n from storage.objects where bucket_id = 'avatars';
  if n <> 1 then raise exception 'ASSERT U1 只能看到自己的 1 个头像，实际 %', n; end if;

  begin
    insert into storage.objects (bucket_id, name) values ('avatars', '11111111-1111-1111-1111-111111111111/c.png');
    raise exception 'ASSERT authenticated 不应能直接写自己的头像（写入走 service_role）';
  exception when insufficient_privilege then null; end;
  begin
    insert into storage.objects (bucket_id, name) values ('avatars', '22222222-2222-2222-2222-222222222222/x.png');
    raise exception 'ASSERT U1 不应能写 U2 目录';
  exception when insufficient_privilege then null; end;
  begin
    insert into storage.objects (bucket_id, name) values ('uploads', '11111111-1111-1111-1111-111111111111/y.pdf');
    raise exception 'ASSERT 0010 不应开放 uploads 写入';
  exception when insufficient_privilege then null; end;

  update storage.objects set name = '11111111-1111-1111-1111-111111111111/a2.png'
    where name = '11111111-1111-1111-1111-111111111111/a.png';
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'ASSERT authenticated 不应能改自己的头像'; end if;
  update storage.objects set name = 'hack' where name like '22222222-%';
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'ASSERT U1 不应能改 U2 头像'; end if;

  delete from storage.objects where bucket_id = 'avatars';
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'ASSERT authenticated 不应能删头像（含自己的）'; end if;

  perform set_config('request.jwt.claim.sub', '', true);
  select count(*) into n from storage.objects where bucket_id = 'avatars';
  if n <> 0 then raise exception 'ASSERT 无登录身份不应看到头像'; end if;
end $$;
reset role;

set role anon;
do $$ declare n int; begin
  begin
    select count(*) into n from storage.objects;
    raise exception 'ASSERT anon 不应能读 storage.objects';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

-- 清理，避免影响后续冒烟
delete from storage.objects where bucket_id = 'avatars' or name = '11111111-1111-1111-1111-111111111111/doc.pdf';
update profile set avatar_file_id = null where id = '11111111-1111-1111-1111-111111111111';
delete from upload_file where user_id = '11111111-1111-1111-1111-111111111111' and storage_key like '11111111-%';
