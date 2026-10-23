-- 任务: BE-1｜作者: opcs-后端开发｜日期: 2026-10-23
-- 目的: 补 quota_warn_log RLS、收回仅 service_role 表权限、Storage 私有桶与本人只读策略
-- 回滚: 前滚迁移 drop policy storage_owner_read；delete from storage.buckets where id in (...)（桶需为空）
-- 0006 BE-1：RLS 补漏 + Storage 私有桶策略（opcs-后端开发，2026-10-23）
-- 补漏：quota_warn_log 原未开 RLS，PostgREST 下会被 anon/authenticated 直接读写
alter table quota_warn_log enable row level security;  -- 无策略：仅 service_role
revoke all on quota_warn_log from anon, authenticated;
revoke all on otp_send_log, llm_call_log from anon, authenticated;

-- Storage：三个私有桶；路径约定 {user_id}/...，本人只读，写入/删除只走 service_role（BFF）
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values
  ('uploads', 'uploads', false, 10485760, array['text/plain','text/markdown','application/pdf']),
  ('ppt',     'ppt',     false, 52428800, null),
  ('exports', 'exports', false, 104857600, array['application/zip'])
on conflict (id) do nothing;

drop policy if exists storage_owner_read on storage.objects;
create policy storage_owner_read on storage.objects for select to authenticated
  using (bucket_id in ('uploads','ppt','exports') and (storage.foldername(name))[1] = auth.uid()::text);
-- 不建 insert/update/delete 策略：用户端只能通过 10 分钟签名 URL 下载，上传与删除由服务端 service_role 完成
