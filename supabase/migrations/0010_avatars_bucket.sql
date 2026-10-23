-- 目的: 头像（L1-0010）：私有桶 avatars（2MB，仅 jpeg/png），本人只读自己目录；写入一律走服务端 service_role。
--       upload_file 支持 purpose='avatar' 与 image/jpeg、image/png；profile 加 avatar_file_id。
-- 回滚: 前滚迁移 drop policy avatars_owner_select；alter table profile drop column avatar_file_id；
--       恢复 upload_file_purpose_check / upload_file_mime_check 原值（需先清掉 avatar 行）；delete from storage.buckets where id = 'avatars'（桶需为空）
-- 0010 L1（opcs-后端开发，2026-10-23）。可重复执行。参数以 openapi 2.2.0 为准。

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values
  ('avatars', 'avatars', false, 2097152, array['image/jpeg','image/png'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- 本人只读自己目录；增删改不对 authenticated 开放（服务端 service_role 绕过 RLS）。不改 0006 的 storage_owner_read。
drop policy if exists avatars_owner_insert on storage.objects;
drop policy if exists avatars_owner_update on storage.objects;
drop policy if exists avatars_owner_delete on storage.objects;
drop policy if exists avatars_owner_select on storage.objects;
create policy avatars_owner_select on storage.objects for select to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);

-- upload_file：purpose 加 'avatar'，mime 加 image/jpeg、image/png
alter table upload_file drop constraint if exists upload_file_purpose_check;
alter table upload_file add constraint upload_file_purpose_check
  check (purpose in ('entry','reading','resume','jd','avatar'));
alter table upload_file drop constraint if exists upload_file_mime_check;
alter table upload_file add constraint upload_file_mime_check
  check (mime in ('text/markdown','text/plain','application/pdf','image/jpeg','image/png'));

-- profile：当前头像文件；文件删除后置空
alter table profile add column if not exists avatar_file_id uuid references upload_file(id) on delete set null;
