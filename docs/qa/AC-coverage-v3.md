# AC coverage v3

164 appendix E rows (P0 152, P1 12), same ids as C18 `cbc04ab` `docs/qa/AC映射表.md`. This is the AC to evidence table for the Q5-11 beta checklist. No code.

`tested on main` means `origin/main` `ab4be0c` has a case that asserts the AC. That tip is ahead of this branch's base `c673106` and already contains the merged batch 5-7 work (BE-5 r4, Q5-10 export, Q7-01/02/03/04/09, BE-10-1 steps 1-2). A done task that is not on that tip stays `in queue <task>`. `waits BE-5 r3 or FE-B merge` is only the rows whose remaining case is the FE-B r3 stack (C9b, C14). BE-5 r4 is already on main, so no row waits on BE-5.

Batch 5-7 tasks still not done: `Q7-13-copy-key-usage` and `Q7-14-export-hidden` (both running). They do not own an appendix row. Q7-13 scans copy-key usage. Q7-14 hides the export control; AC-14-1..5 are already tested on main. The one `in progress` row is AC-G-19, which no queue task has taken.

| AC | status | evidence |
|---|---|---|
| AC-01-1 | tested on main | web/tests/auth-lib.test.ts:AC-01-1 未勾选协议：获取验证码不进入 sending，提示 auth.terms_required 并抖动 |
| AC-01-2 | tested on main | web/tests/auth-lib.test.ts:AC-01-2 abc@ 不合法 |
| AC-01-3 | tested on main | web/tests/auth-api.test.ts:AC-01-3 白名单内发码 204；60 秒内再发 429 RATE_LIMITED 带 Retry-After |
| AC-01-4 | tested on main | web/tests/auth-api.test.ts:AC-01-4 同邮箱当天已发 10 次 → RATE_LIMITED |
| AC-01-5 | tested on main | web/tests/auth-api.test.ts:AC-01-5 验证码过期 → OTP_EXPIRED |
| AC-01-6 | tested on main | web/tests/auth-api.test.ts:AC-01-6 连错 5 次后正确码也失效；第 1–4 次 n 依次为 4,3,2,1 |
| AC-01-7 | tested on main | web/tests/auth-api.test.ts:AC-01-7 新用户验证通过 → 保存会话，去 P03；完成引导后 /me.onboarded=true |
| AC-01-8 | tested on main | web/tests/auth-api.test.ts:AC-01-8 老用户 → P04 |
| AC-01-9 | tested on main | web/tests/components/login-responsive.test.tsx:AC-01-9 宽度 ${width}：登录页与邮箱弹层无固定宽度类，且能完成登录 |
| AC-01-10 | tested on main | web/tests/auth-api.test.ts:AC-01-10 白名单外 → 403 NOT_INVITED |
| AC-01-11 | tested on main | web/tests/auth-api.test.ts:AC-01-11 邮件服务失败 → 502 EMAIL_SEND_FAILED；S37 停用 → 403 ACCOUNT_DISABLED |
| AC-02-0 | tested on main | web/tests/components/login-responsive.test.tsx:AC-02-0 宽度 375：邮箱为主按钮，微信为次按钮并带即将开放 |
| AC-02-1 | tested on main | web/tests/components/login-screen.test.tsx:AC-02-1 勾选/未勾选点微信都只弹 auth.wechat_soon + 埋点，不弹协议提示、不发请求 |
| AC-03-1 | tested on main | web/tests/auth-lib.test.ts:AC-03-1 只选数据仓库 → 7 个分类 |
| AC-03-2 | tested on main | web/tests/auth-api.test.ts:AC-03-2 跳过 → 只有读书空间 |
| AC-03-3 | tested on main | web/tests/auth-lib.test.ts:AC-03-4 未选置灰；AC-03-3 大数据开发 8 个分类；按钮文案带已选数 |
| AC-03-4 | tested on main | web/tests/auth-lib.test.ts:AC-03-4 未选置灰；AC-03-3 大数据开发 8 个分类；按钮文案带已选数 |
| AC-04-1 | tested on main | web/tests/components/knowledge-p06.test.tsx:AC-04-1 新建同名空间：提示 space.name_exists，「创建」置灰直到改名 |
| AC-04-2 | tested on main | web/tests/components/knowledge-p06.test.tsx:AC-04-2 删除有条目的分类：弹窗显示 entry_count，必须选移到其他分类或一起删除 |
| AC-04-3 | tested on main | web/tests/components/knowledge-p06.test.tsx:AC-04-3 已有 20 个空间：新建置灰并提示 space.limit；服务端 LIMIT_EXCEEDED(resource=space) 也提示 |
| AC-04-4 | in queue Q5-07-f04-f05-fe-tests | Q5-07-f04-f05-fe-tests |
| AC-04-5 | tested on main | web/tests/components/knowledge-list.test.tsx:空间带条目数，分类按 sort 排列（AC-04-5 排序保存后刷新顺序保持） |
| AC-04-6 | in queue Q7-10-a11y-dialogs-forms | Q7-10-a11y-dialogs-forms |
| AC-05-1 | tested on main | web/tests/components/entry-narrow.test.tsx:AC-05-1 宽度 ${width}：详情与编辑无固定宽度，标题为空不能保存 |
| AC-05-2 | tested on main | web/tests/components/knowledge-p06.test.tsx:AC-05-2 上传 12MB PDF：提示 upload.too_large，不发请求 |
| AC-05-3 | tested on main | web/tests/components/knowledge-p06.test.tsx:AC-05-3 扫描件 PDF：服务端 422 SCANNED_PDF → upload.scanned_pdf |
| AC-05-4 | tested on main | web/tests/components/entry-p05.test.tsx:AC-05-4 自动保存只写 localStorage，不发 PATCH、不加 version |
| AC-05-5 | tested on main | web/tests/components/knowledge-p06.test.tsx:AC-05-5 选 .docx：提示 upload.bad_type |
| AC-06-1 | tested on main | web/tests/components/drawer-narrow.test.tsx:AC-06-1 宽度 ${width}：录入抽屉上下排列且无固定宽度 |
| AC-06-2 | tested on main | web/tests/components/drawer-narrow.test.tsx:AC-06-2 宽度 ${width}：AI 对比左右栏改为上下堆叠 |
| AC-06-3 | tested on main | web/tests/components/knowledge-organize.test.tsx:AC-06-3 重新整理超时：文案 organize.timeout，原文保留，可重试，额度不变 |
| AC-06-4 | tested on main | web/tests/components/knowledge-organize.test.tsx:AC-06-4 次数用完整理按钮置灰（S36），直接保存仍可用并入库 |
| AC-06-5 | in queue Q7-05-embed-keys-rebase | Q7-05-embed-keys-rebase |
| AC-06-6 | needs real model, manual or boss | C15a-eval-datasets |
| AC-07-1 | tested on main | web/tests/components/search-narrow.test.tsx:AC-07-1 宽度 ${width}：搜索框和筛选项无固定宽度，窄屏各自占满一行 |
| AC-07-2 | needs real model, manual or boss | C15a-eval-datasets |
| AC-07-3 | tested on main | web/tests/components/search-p07.test.tsx:AC-07-3 无匹配：显示 S9 search.empty 和「去问 AI」 |
| AC-07-4 | tested on main | web/tests/components/search-p07.test.tsx:AC-07-4 筛选空间 A：只带 space_ids=[A]，结果只来自 A |
| AC-07-5 | tested on main | web/tests/client-stream.test.ts:AC-07-5 search degraded |
| AC-08-1 | tested on main | web/tests/components/ask-p08.test.tsx:AC-08-1 AC-08-6 流式回答附 1–5 条引用，[n] 可跳到对应条目 |
| AC-08-2 | tested on main | web/tests/chat-api.test.ts:AC-08-2 混合分 0.34/向量分 0.44 无依据且计次，0.35 与 0.45 有依据 |
| AC-08-3 | tested on main | web/tests/chat-api.test.ts:AC-08-3 已满 50 次再问返回 QUOTA_EXCEEDED，不写入消息 |
| AC-08-4 | tested on main | web/tests/chat-api.test.ts:AC-08-4 中断与上游错误不计次，重试带 retry_of |
| AC-08-5 | tested on main | web/tests/chat-api.test.ts:AC-08-5 第 40 次成功 warn80 为真，第 41 次不再提示 |
| AC-08-6 | tested on main | web/tests/chat-api.test.ts:AC-08-6 引用满足 (a)(b)(c)，不合规则判 cite_invalid |
| AC-08-7 | tested on main | web/tests/chat-api.test.ts:AC-08-7 用户内容包在分隔符里，回答不回显系统提示 |
| AC-08-8 | tested on main | web/tests/components/ask-narrow.test.tsx:AC-08-8 宽度 ${width}：问老己无固定宽度，并显示免责声明 |
| AC-08-9 | tested on main | web/tests/chat-api.test.ts:AC-08-9 无 [n] 或引用越界降级为非知识库，并记 cite_invalid，仍计次 |
| AC-09-1 | tested on main | web/tests/prep-ui.test.tsx:AC-09-1 JD 49 字拦截，50 字可提交 |
| AC-09-2 | tested on main | web/tests/prep-ui.test.tsx:AC-09-2 生成核心解读、硬软技能和三条发展线，进度 100 |
| AC-09-3 | in queue BE8-3-jobcard-tests | BE8-3-jobcard-tests |
| AC-09-4 | in queue P1-22-question-predict | P1-22-question-predict |
| AC-09-5a | tested on main | web/tests/prep-ui.test.tsx:AC-09-5a 自述或知识库命中只显示未上传简历，不显示低置信度 |
| AC-09-5b | tested on main | web/tests/prep-ui.test.tsx:AC-09-5b 无简历匹配卡显示上传简历，点击打开简历字段 |
| AC-09-6 | tested on main | web/tests/prep-ui.test.tsx:AC-09-6 无简历无自述无知识库时显示匹配引导，押题格标通用题 |
| AC-09-7 | needs real model, manual or boss | C15a-eval-datasets |
| AC-09-8 | tested on main | web/tests/prep-ui.test.tsx:AC-09-8 勾选刷新后仍在，去补笔记预填空间和分类 |
| AC-09-9 | tested on main | web/tests/prep-ui.test.tsx:AC-09-9 步骤 1 失败提示失败且不扣次，可以重新生成 |
| AC-09-10a | tested on main | web/tests/prep-ui.test.tsx:AC-09-10a 岗位解析次数用完后按钮置灰并提示额度用尽 |
| AC-09-10b | tested on main | web/tests/server/prep/questions-service.test.ts:AC-09-10b questions_daily 已用 5 次再生成返回 quota.exhausted（S36），不调模型 |
| AC-09-11 | tested on main | web/tests/prep-mock.test.ts:AC-09-11 一分钟内第 3 次生成提示太频繁且不计次 |
| AC-09-12 | in queue C13a-prep-states-assertions | C13a-prep-states-assertions |
| AC-09-13 | tested on main | web/tests/track.test.ts:AC-09-13 只保留白名单键，丢弃正文类字段 |
| AC-09-14 | in queue P1-21-truth-strategy | P1-21-truth-strategy |
| AC-09-15 | tested on main | web/tests/server/prep/questions-service.test.ts:AC-09-15 六类都有考察点，命中条目保留 entry_ids，PATCH 后刷新仍在 |
| AC-09-16 | tested on main | web/tests/server/resume/upload.test.ts:AC-09 >10MB 413 PAYLOAD_TOO_LARGE |
| AC-09-17a | tested on main | web/tests/prep-mock.test.ts:AC-09-17a 步骤 2 失败保留预留，重试成功只结算 1 次 |
| AC-09-17b | tested on main | web/tests/prep-mock.test.ts:AC-09-17b 步骤 3 失败与重试不再改配额 |
| AC-09-18 | in queue BE8-3-jobcard-tests | BE8-3-jobcard-tests |
| AC-09-19 | in queue BE8-3-jobcard-tests | BE8-3-jobcard-tests |
| AC-09-20 | needs real model, manual or boss | C15a-eval-datasets |
| AC-09-21 | in queue BE8-3-jobcard-tests | BE8-3-jobcard-tests |
| AC-09-22 | tested on main | web/tests/prep-ui.test.tsx:AC-09-22 高分 happy，证据不足则低置信度且没有 J7 |
| AC-09-23 | tested on main | web/tests/prep-ui.test.tsx:AC-09-23 部分失败进度 0 且无小己，重试成功后进度 100 |
| AC-09-24 | tested on main | web/tests/prep-ui.test.tsx:AC-09-24 引导态和步骤失败无小己，编辑弹窗是 mini |
| AC-09-25 | tested on main | web/tests/prep-mock.test.ts:AC-09-25 第 4 次重试此步达卡上限，重新生成仍计 1 次 |
| AC-09-26 | in queue Q5-05-fu-redact | Q5-05-fu-redact |
| AC-09-27 | tested on main | web/tests/server/resume/redact.test.ts:AC-09-27 MOCK_REDACT_SKIP 跳过后兜底命中 |
| AC-09-28 | needs real model, manual or boss | Q5-11-beta-acceptance-checklist |
| AC-09-29 | tested on main | web/tests/server/resume/redact.test.ts:AC-09-29 样本输出与 expected 完全一致 |
| AC-09-30 | in queue BE8-3-fu-ac-gaps | BE8-3-fu-ac-gaps |
| AC-09-31 | tested on main | web/tests/server/resume/upload.test.ts:AC-09-38 成功：清空原文、删原文件、写脱敏文本、埋点一次、日志无原文 |
| AC-09-32 | tested on main | web/tests/prep-mock.test.ts:AC-09-32 脱敏失败的解析按无简历计 1 次，响应 redact_status=failed |
| AC-09-33 | in queue cron-2-tests | cron-2-tests |
| AC-09-34 | in queue Q5-05-fu-redact | Q5-05-fu-redact |
| AC-09-35 | in queue Q5-05-fu-redact | Q5-05-fu-redact |
| AC-09-36 | tested on main | web/tests/prep-ui.test.tsx:AC-09-36 岗位卡达到上限后不能新建 |
| AC-09-37 | tested on main | web/tests/server/resume/routes.test.ts:AC-09-37 开关关闭 403 RESUME_UPLOAD_DISABLED，带 request_id |
| AC-09-38a | needs real model, manual or boss | Q5-11-beta-acceptance-checklist |
| AC-09-38b | needs real model, manual or boss | Q5-11-beta-acceptance-checklist |
| AC-09-39 | tested on main | web/tests/prep-ui.test.tsx:AC-09-39 确认删除后 toast、切到下一张，次数不退，无卡进空态 |
| AC-09-40 | in queue BE8-3-jobcard-tests | BE8-3-jobcard-tests |
| AC-09-41 | tested on main | web/tests/prep-mock.test.ts:AC-09-41 普通重传计次，J14 后第一次重新生成免费 |
| AC-09-42 | in queue BE9-checklist-flags | BE9-checklist-flags |
| AC-09-43 | tested on main | web/tests/prep-mock.test.ts:AC-09-43 用户当日重试达 10 次后返回 scope=user |
| AC-09-44 | in queue BE9-checklist-flags | BE9-checklist-flags |
| AC-09-47 | tested on main | web/tests/prep-mock.test.ts:AC-09-47 删卡保留共享简历，删简历清空正文但保留各卡快照 |
| AC-09-48 | in queue BE8-3-fu-ac-gaps | BE8-3-fu-ac-gaps |
| AC-09-49 | in queue Q4-02-quota-rpc-sql-tests | Q4-02-quota-rpc-sql-tests |
| AC-09-50 | in queue Q4-02-quota-rpc-sql-tests | Q4-02-quota-rpc-sql-tests |
| AC-09-51 | tested on main | web/tests/mocks.test.ts:AC-09-51 409 TASK_IN_PROGRESS |
| AC-09-52 | tested on main | web/tests/mocks.test.ts:AC-09-52 RETRY_EXPIRED、RETRY_LIMIT scope、AC-09-48 RESUME_UPLOAD_DISABLED |
| AC-09-53 | tested on main | web/tests/mocks.test.ts:AC-09-53 J25 确认后额度已满 429 quota.exhausted |
| AC-10-1 | tested on main | web/tests/chat-api.test.ts:AC-10-1 首句生成标题并置顶；标题失败时截取前 30 字 |
| AC-10-2 | tested on main | web/tests/chat-api.test.ts:AC-10-2 关闭引用知识库时回答不含 [n]；打开时带引用 |
| AC-10-3 | tested on main | web/tests/chat-api.test.ts:AC-10-3 搜索只命中标题或正文相符的会话 |
| AC-10-4 | tested on main | web/tests/components/chat-narrow.test.tsx:AC-10-4 宽度 ${width}：会话抽屉打开可见列表，关闭后主区可点 |
| AC-11-1 | tested on main | web/tests/chat-api.test.ts:AC-11-1 读书会话书名为空或超过 50 字、作者超过 50 字时拒绝 |
| AC-11-2 | tested on main | web/tests/components/reading-p13.test.tsx:AC-11-2 发送笔记后返回观点、金句、章节、感悟，并计 1 次 qa |
| AC-11-3 | tested on main | web/tests/components/reading-narrow.test.tsx:AC-11-3 宽度 ${width}：读书抽屉打开可见列表，关闭后主区可点 |
| AC-12-1 | tested on main | web/tests/server/ppt/scope-outline.test.ts:AC-12-1 读书会话创建项目，范围初值停在第 1 步 |
| AC-12-2 | tested on main | web/tests/server/ppt/scope-outline.test.ts:AC-12-2/3 大纲顺序可保存，回到范围后内容还在 |
| AC-12-3 | tested on main | web/tests/server/ppt/scope-outline.test.ts:AC-12-2/3 大纲顺序可保存，回到范围后内容还在 |
| AC-12-4 | tested on main | web/tests/server/ppt/scope-outline.test.ts:AC-12-4 页数越界拒绝；AC-12-8 改范围后大纲过期，重生成后清除 |
| AC-12-5 | waits BE-5 r3 or FE-B merge | C9b-ppt-panel-render |
| AC-12-6 | in queue BE10-4-ppt-tests | BE10-4-ppt-tests |
| AC-12-7 | waits BE-5 r3 or FE-B merge | C9b-ppt-panel-render |
| AC-12-8 | tested on main | web/tests/server/ppt/scope-outline.test.ts:AC-12-4 页数越界拒绝；AC-12-8 改范围后大纲过期，重生成后清除 |
| AC-12-9 | in queue Q4-07-ppt-download-policy | Q4-07-ppt-download-policy |
| AC-12-10 | needs real model, manual or boss | C16-pptx-quality-script |
| AC-12-11 | waits BE-5 r3 or FE-B merge | C9b-ppt-panel-render |
| AC-12-12 | in queue Q4-07-fu-gone-reason | Q4-07-fu-gone-reason |
| AC-13-1 | tested on main | web/tests/components/reading-p13.test.tsx:AC-13-1 确认前不建读书分类；确认后新增以书名命名的分类，source=reading |
| AC-13-2 | tested on main | web/tests/components/reading-p13.test.tsx:AC-13-2 同一本书再存时提示已有条数，只新增不覆盖 |
| AC-14-1 | tested on main | web/tests/server/export/ac-f14.test.ts:AC-14-1 两个空间共 10 条，zip 内为空间/分类/标题.md |
| AC-14-2 | tested on main | web/tests/server/export/ac-f14.test.ts:AC-14-2 标题中的「/」在文件名里变成「_」 |
| AC-14-3 | tested on main | web/tests/server/export/ac-f14.test.ts:AC-14-3 没有条目时拒绝导出并提示 export.empty |
| AC-14-4 | tested on main | web/tests/server/export/ac-f14.test.ts:AC-14-4 超过 24 小时返回 GONE 与 export.link_expired |
| AC-14-5 | tested on main | web/tests/server/export/ac-f14.test.ts:AC-14-5 当天第 6 次导出被拒绝 |
| AC-15-1 | tested on main | web/tests/server/profile/avatar.test.ts:AC-15-1 超过 2MB 返回 413 PAYLOAD_TOO_LARGE，刚好 2MB 仍可上传 |
| AC-15-2 | in queue C10a-settings-account | C10a-settings-account |
| AC-15-3 | in queue C10a-settings-account | C10a-settings-account |
| AC-15-4 | in queue Q4-08-fu-profile-error-keys | Q4-08-fu-profile-error-keys |
| AC-16-1 | in queue Q4-04-config-ttl-tests | Q4-04-config-ttl-tests |
| AC-16-2 | in queue Q4-04-config-ttl-tests | Q4-04-config-ttl-tests |
| AC-16-3 | in queue Q4-02-quota-rpc-sql-tests | Q4-02-quota-rpc-sql-tests |
| AC-16-5 | tested on main | web/tests/server/llm/config-log.test.ts:空 system_config 时 circuit_enabled 为 false，花费 1000 仍放行且无 AI_CIRCUIT_OPEN 与 llm_circuit_open |
| AC-16-6 | tested on main | web/tests/server/kb/svc-quota-warn80.test.ts:AC-16-6 六项默认上限的 80% 阈值 |
| AC-16-7 | tested on main | web/tests/server/llm/gateway.core.test.ts:grok-4.7 即使请求 high 也发 low，并写日志 |
| AC-16-8 | in queue BE7-3-quota-lifecycle-tests | BE7-3-quota-lifecycle-tests |
| AC-16-9 | needs real model, manual or boss | A1-help-resume-privacy |
| AC-16-10 | in queue Q5-09-quota-display-tests | Q5-09-quota-display-tests |
| AC-G-1 | in queue A6-scope-scan-achievement | A6-scope-scan-achievement |
| AC-G-2 | in queue A6-scope-scan-achievement | A6-scope-scan-achievement |
| AC-G-3 | needs real model, manual or boss | Q6-15-rag-test-matrix-doc |
| AC-G-4 | needs real model, manual or boss | C17-perf-seed-scripts |
| AC-G-5 | in queue Q7-07-svc-isolation | Q7-07-svc-isolation |
| AC-G-6 | in queue acg6-service-role-scan | acg6-service-role-scan |
| AC-G-7 | tested on main | web/tests/server/resume/upload-security.test.ts:AC-G-7 扩展名是 .pdf 但文件头不是 PDF：415 UNSUPPORTED_FILE_TYPE 且不落库 |
| AC-G-8 | in queue Q7-10-a11y-dialogs-forms | Q7-10-a11y-dialogs-forms |
| AC-G-9 | waits BE-5 r3 or FE-B merge | C14-a11y-viewport-scan |
| AC-G-10 | tested on main | web/tests/server/auth/otp.test.ts:AC-G-10 同一 IP 1 小时内第 21 次（不同邮箱）RATE_LIMITED，不发信 |
| AC-G-11 | tested on main | web/tests/server/export/ac-f14.test.ts:AC-G-11 重名标题生成「标题(2).md」 |
| AC-G-12 | in queue BE4-vector-compensate | BE4-vector-compensate |
| AC-G-13 | in queue Q4-07-ppt-download-policy | Q4-07-ppt-download-policy |
| AC-G-14 | needs real model, manual or boss | Q5-11-beta-acceptance-checklist |
| AC-G-15 | in queue BE8-3-jobcard-tests | BE8-3-jobcard-tests |
| AC-G-16 | in queue BE8-3-fu-ac-gaps | BE8-3-fu-ac-gaps |
| AC-G-17 | tested on main | web/tests/server/resume/job-cards-send-fallback.test.ts:AC-G-17 上传时已失败（无快照）同样按无简历计 1 次，模型看不到原文 |
| AC-G-18 | in queue P1-21-truth-strategy | P1-21-truth-strategy |
| AC-OPS-1 | needs real model, manual or boss | Q5-11-beta-acceptance-checklist |
| AC-OPS-2 | needs real model, manual or boss | Q4-10-ops-inspection-sql |
| AC-G-19 | in progress | Q5-11-beta-acceptance-checklist |
| AC-V-1 | in queue C13a-prep-states-assertions | C13a-prep-states-assertions |

## Counts

| status | rows |
|---|---|
| tested on main | 100 |
| in queue | 45 |
| waits BE-5 r3 or FE-B merge | 4 |
| needs real model, manual or boss | 14 |
| in progress | 1 |
| total | 164 |
