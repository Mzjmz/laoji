| 事件 | 属性 | 上报方 |
|---|---|---|
| page_view | page | 前端 |
| login_click / login_success | method | 前端 |
| login_code_send | result(sent/whitelist/rate/send_fail)、email_domain（仅白名单拒绝时） | 服务端 |
| login_fail | fail_reason(invalid_email/bad_code/expired/voided) | 前端 |
| wechat_login_placeholder_click | page、device、is_new_visitor | 仅前端 |
| onboarding_complete | roles、skipped | 前端 |
| space_create / category_create | type（v2.7.12：只在创建成功时上报，不带 success 字段；失败不上报） | 服务端 |
| entry_create / entry_ai_organize / entry_confirm | source_type、split_count、confirmed_count、duration_ms、success | 服务端 |
| search | mode、result_count、latency_ms | 前端 |
| qa_ask / qa_answer | scope、citation_count、no_kb_hit、status | 服务端 |
| qa_feedback | value(up/down)、answer_id、job_card_id（v2.5 必填；非岗位卡场景为 null，不计入价值实现） | 前端 |
| chat_send | use_kb | 服务端 |
| jobcard_create | job_card_id、source(paste/file)、has_resume、has_self_intro、jd_len_bucket | 服务端 |
| jd_analyze_done / jd_analyze_fail | job_card_id、duration_ms、skill_count；fail_reason（v2.5 增加 partial：部分步骤失败时上报 fail_reason=partial，同时照常上报 jd_analyze_step_fail） | 服务端 |
| skill_match_done | job_card_id、score_bucket、basis(resume/kb/self/none)、gap_count、evidence_count | 服务端 |
| questions_generate | job_card_id、question_count、generic(true/false) | 服务端 |
| question_expand / question_mark | category；status | 前端 |
| checklist_item_check / checklist_to_entry | job_card_id、checklist_item_id（同一 item 反复勾选按一次去重；checklist_item_id 为 uuid，勾选/编辑不变，重新生成时换新） | 前端 |
| ppt_download_link | result(ok/limit/expired)（v2.5，对应 AC-G-13；服务端上报，410/429 也上报） | 服务端 |
| reading_session_create | has_file | 服务端 |
| ppt_step_enter / ppt_generate | step；page_count、template_id、success、duration_ms | 前端 / 服务端 |
| reading_to_kb（P1） / export_md（P1） | entry_count；scope、entry_count、success | 服务端 |
| jd_analyze_step_fail / jd_analyze_step_retry | step(breakdown/match/plan)、fail_reason；jd_analyze_step_retry 另带 job_card_id（v2.7.10，重试日计数按当日该事件条数） | 服务端 |
| evidence_validation | dropped_count、kept_count | 服务端 |
| resume_redact_result（v2.7） | upload_file_id、result(ok/failed/parse_failed)、fail_reason（redact_fail_reason 或 parse_fail_reason）、redacted_count；解析或脱敏出终态时上报一次，不含正文 | 服务端 |
| prep_retry_limit（v2.7） | job_card_id、scope(card/user)；返回 429 RETRY_LIMIT 时 | 服务端 |
| j14_free_regen_used（v2.7） | job_card_id；job_card.j14_free_regen_used 从 false 置为 true 的那次 | 服务端 |
| late_result_discarded（v2.7.4） | job_card_id、kind、step；预留已释放/lease_token 不符时迟到结果被丢弃的那次（不写结果、不结算） | 服务端 |
| quota_warn / quota_hit | key、used、limit | 服务端 |
| quota_blocked_click | key | 前端 |
| achievement_placeholder_click | position | 前端 |
