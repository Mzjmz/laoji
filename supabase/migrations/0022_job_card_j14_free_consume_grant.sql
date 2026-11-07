-- 任务: T70-03｜作者: opcs-后端开发｜日期: 2026-11-07
-- 目的: 客户端角色不能直接消费 J14 免费重新生成，也不能自己把 j14_free_pending 写成 true。
--       消费仍是服务端一条条件 UPDATE：同时写 used=true、pending=false、analyze_status=generating。
--       只返回 1 行的那次才算抢到。并发时行锁让第二次匹配 0 行。
--       语句失败由数据库整句回滚，pending 与 used 不会停在各改一半的中间态。
--       不新增函数、表或策略。产品已撤销库内原子消费，以及事件与状态同一事务。
--       事件只在该 UPDATE 返回 1 行之后由服务端写一条。写入失败不回滚这两列。
--       anon / authenticated 去掉表级 INSERT、UPDATE，再按列授回。消费两列不在清单里。
--       service_role 保持表级权限，服务端照常写。本文件不 UPDATE 任何行，不重置 j14_free_regen_used。
--       以后给 job_card 加列，客户端要写该列必须另写迁移显式 GRANT。
-- 回滚: supabase/migrations/down/0022_job_card_j14_free_consume_grant.down.sql
-- 批准: 老板 2026-11-07 15:35 经总控PM。仅本地 laoji-testdb（54329）与 supabase_db_laoji（55322）。

revoke insert, update on table public.job_card from public, anon, authenticated;

grant insert (
  id, user_id, title, company, jd_text, jd_file_id, resume_file_id, self_intro,
  resume_snapshot, config_snapshot, step_status, analyze_status, questions_status,
  match_score, match_basis, confidence, breakdown_json, match_json, plan_json,
  questions_json, generic_questions, progress, stale, last_error, created_at,
  updated_at, deleted_at, redact_status, redact_fail_reason
), update (
  id, user_id, title, company, jd_text, jd_file_id, resume_file_id, self_intro,
  resume_snapshot, config_snapshot, step_status, analyze_status, questions_status,
  match_score, match_basis, confidence, breakdown_json, match_json, plan_json,
  questions_json, generic_questions, progress, stale, last_error, created_at,
  updated_at, deleted_at, redact_status, redact_fail_reason
) on table public.job_card to anon, authenticated;
