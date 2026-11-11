# 错误码与文案

由 `docs/spec/error-codes.json` 生成。改 json 后在 `web` 目录执行 `pnpm gen:errors`。共 29 个错误码、49 行映射、122 条文案。

## 文案

| key | 文案 |
|---|---|
| auth.terms_required | 请先阅读并同意用户协议和隐私政策 |
| auth.email_invalid | 邮箱格式不正确 |
| auth.not_invited | 老己还在小范围内测，这个邮箱暂时不在邀请名单里。想参加可以发邮件到 mzpppplz@163.com。 |
| auth.send_failed | 发送失败，请稍后重试 |
| auth.rate_limited | 操作太频繁，请 {X} 分钟后再试 |
| auth.code_wrong | 验证码错误，还可尝试 {n} 次 |
| auth.code_expired | 验证码已过期，请重新获取 |
| auth.code_invalidated | 验证码已失效，请重新获取 |
| auth.wechat_soon | 微信登录即将开放，请先使用邮箱登录 |
| onboarding.need_role | 至少选择 1 个岗位才能进入 |
| space.name_exists | 空间名已存在 |
| space.limit | 已达到 20 个空间上限 |
| space.empty | 还没有空间，先建一个吧 |
| upload.too_large | 文件不能超过 10MB |
| upload.scanned_pdf | 暂不支持扫描版 PDF |
| upload.bad_type | 不支持 .{ext} 格式 |
| organize.timeout | 整理超时，原文已保留，未扣次数 |
| organize.running | 正在整理，完成后会显示对比结果… |
| entry.version_conflict | 这条内容在别处改过了，你的草稿已保留。刷新后可以重新编辑。 |
| entry.limit | 这个空间的条目满了，删掉一些再添加吧 |
| entry.too_long | 这条内容过长，请缩短后再试 |
| category.limit | 每个空间最多 50 个分类，先合并或删除一些再建吧 |
| category.name_exists | 分类名已存在，换一个吧 |
| category.empty | {分类名} 还是空的 |
| category.empty_all | 当前分类还没有条目 |
| entry.leave_unsaved | 离开后修改不会保存。10 秒前有自动保存的草稿，下次打开可以恢复。 |
| entry.draft_overwrite_title | 恢复草稿 |
| search.degraded | 语义检索暂不可用，已切换为关键词检索 |
| search.empty | 没找到「{q}」，试试换个说法，或者用 AI 问答 |
| qa.no_kb | 知识库中未找到依据 |
| qa.non_kb_tag | 非知识库内容 |
| qa.interrupted | 生成中断，本次不计次数 |
| qa.timeout | 答案可能还在生成，稍后刷新看看 |
| ai.disclaimer | AI 生成，仅供参考 |
| quota.warn80 | 今天的{功能}还剩 {n} 次，明天 0 点恢复 |
| quota.exhausted | 今天的{功能}次数用完了，明天 0 点（北京时间）恢复 |
| ai.circuit_open | AI 服务暂时维护中，请稍后再试，本次不扣次数。 |
| ai.failed | 生成失败，请稍后再试 |
| prep.no_card | 还没有岗位卡，粘贴一份 JD 开始备战 |
| prep.jd_too_short | JD 太短了，至少 50 个字才能分析 |
| prep.company_too_long | 公司名称过长，请缩短后再试 |
| prep.jd_too_long | JD 内容过长，请缩短后再试 |
| prep.title_too_long | 岗位名称过长，请缩短后再试 |
| prep.generating | 正在分析岗位，大约需要 1 分钟… |
| prep.steps_locked | 更多功能即将开放 |
| prep.progress_rule | 拆解、匹配和清单都完成后，进度才到 100%。 |
| prep.generating_update | 正在分析岗位，完成后会自动更新。 |
| prep.questions_generating | 正在生成押题，完成后自动显示… |
| prep.failed | 生成失败，可以重试，本次不扣次数 |
| prep.circuit_open | AI 服务暂时维护中，请稍后再试，本次不扣次数。 |
| prep.too_fast | 操作太频繁，请 1 分钟后再试 |
| prep.self_intro_limit | 自述最多 500 字 |
| prep.match_high | 匹配度很高，看看备战清单查漏补缺吧 |
| prep.coming_soon | 即将开放 |
| prep.retry_limit_card | 这张卡今天「重试此步」已用完 3 次，明天 0 点恢复。也可以点「重新生成」，会用掉 1 次岗位解析。 |
| prep.retry_limit_user | 你今天「重试此步」已用完 10 次，明天 0 点恢复。也可以点「重新生成」，会用掉 1 次岗位解析。 |
| prep.resume_pending | 正在去除简历里的个人信息…… |
| prep.job_cards_full | 岗位卡已满 50 张，删掉不用的卡再新建 |
| prep.upload_hint | 支持 PDF / MD / TXT，10MB 以内。去除个人信息后立即删除原文件；格式读不出的最多保留 24 小时。 |
| prep.step_failed | 这一步没生成好，点「重试此步」。重试本身不额外扣次数；这一轮还没计过次的，成功后补计 1 次。 |
| prep.match_low_conf | 依据较少，分数仅供参考 |
| prep.cross_border | 简历会先自动去掉个人信息再交给 AI，个别写法可能漏掉，自述里请别写。[了解更多] |
| prep.resume_redact_failed | 为保护隐私，这份简历里还有联系方式没能自动去掉，已经删除了这份文件。这次先按「没有简历」来分析，分析成功照常计 1 次。删掉手机号、邮箱或证件号后点「重新上传」，上传不扣次数，之后这张卡可以免费重新生成一次。 |
| prep.delete_card_confirm | 删除后不可恢复：这张卡的 JD、简历副本、自述、岗位解析、匹配度和备战清单会一起删除，原简历保留。今天已用的次数不退回。 |
| prep.card_deleted | 已删除岗位卡 |
| prep.resume_parse_failed | 这份简历的格式读不出来，换成 PDF、MD 或 TXT 再上传试试，不扣次数。 |
| prep.resume_delete_confirm | 删除后不可恢复。已建岗位卡里的简历副本不会删除，如需删除请删卡。 |
| prep.evidence_jd | 依据 JD |
| prep.match_no_resume | 未上传简历，仅供参考 |
| prep.upload_resume_cta | 上传简历，匹配更准 |
| prep.match_guide | 还没有可对照的信息。上传简历、写一段自述或记录几条知识，就能计算匹配度 |
| prep.q_generic | 通用题（仅基于 JD，未结合你的经历） |
| prep.no_evidence | 暂无依据，建议补充 |
| ppt.pages_range | 页数需在 3–30 之间 |
| ppt.stale | 范围已修改，请重新确认大纲 |
| ppt.failed | 生成失败，已退回次数 |
| ppt.link_limit | 今天这个文件的下载次数已用完（每天 10 次），明天再来下载吧，不扣生成次数。 |
| prep.resume_updated | 简历已更新，点『重新生成』就能按新简历重新匹配，会用掉 1 次岗位解析。 |
| prep.resume_updated_free | 简历已更新，点『重新生成』按新简历再分析一遍，这张卡的这一次免费。 |
| prep.retry_expired | 这一轮是前一天开始的，已经不能再重试此步。点「重新生成」，会用掉今天 1 次岗位解析。 |
| prep.regenerate_confirm | 重新生成会用掉今天 1 次岗位解析，这一轮没完成的步骤不再重试。 |
| prep.resume_upload_disabled | 简历上传暂时关闭了，可以先用 JD 和自述来分析。 |
| auth.account_disabled | 账号已停用，如有疑问请联系 mzpppplz@163.com |
| common.session_expired | 登录已过期，请重新登录 |
| common.not_found | 这条内容找不到了，可能已经被删除 |
| common.error | 出了点问题，请稍后再试 |
| common.too_long | 内容过长，请缩短后再试 |
| common.expired | 已失效，请重新获取 |
| common.loading | 正在加载… |
| common.load_more | 加载更多 |
| common.load_failed | 没加载出来，点一下重试 |
| common.elapsed | 已进行 {m} 分 {s} 秒 |
| common.stop | 停止 |
| common.no_charge | 本次不扣次数 |
| config.load_failed | 登录配置加载失败，请重试 |
| prep.task_in_progress | 这张卡正在生成中，请等这次完成后再操作，本次不扣次数。 |
| ppt.link_expired | 下载入口已关闭（生成超过 7 天），请重新生成 |
| ppt.file_deleted | 文件已被清理，请重新生成 |
| export.empty | 还没有可导出的条目 |
| export.go_new | 去知识库新建 |
| export.link_expired | 导出链接已过期 |
| profile.avatar_too_large | 头像不能超过 2MB |
| profile.nickname_too_long | 昵称最多 20 个字 |
| profile.delete_by_email | 请发邮件至 mzpppplz@163.com 申请注销，我们核实后在 7 个工作日内处理，数据将被永久删除。 |
| reading.kb_dup | 这本书已经有 {n} 条笔记 |
| reading.kb_saved | 已存入知识库「{书名}」，共 {n} 条 |
| reading.empty | 还没有读书会话，新建一个开始读书吧 |
| conversation.book_title_too_long | 书名最多 50 个字 |
| conversation.book_author_too_long | 作者名最多 50 个字 |
| entry.embedding_pending | 语义索引生成中，暂时只能被关键词搜到 |
| entry.embedding_failed | 语义索引失败，可关键词检索 |
| chat.example_1 | 项目经历怎么讲才不像流水账？ |
| chat.example_2 | 帮我出 3 道 Hive 调优题 |
| chat.example_3 | Flink 反压是怎么回事？ |
| auth.local_mailbox_hint | 本机试用：验证码发到本机收件箱 http://127.0.0.1:55324（桌面「老己-收验证码」），不会发到你的真实邮箱 |
| ppt.outline_generating | 正在生成大纲，完成后自动进入下一步… |
| trial.bridge_notice | 试用模式：每一步 AI 由本机 Grok Build 处理，可能要几分钟。请等它完成，不要重复提交。 |
| about.embedding_mock | 试用模式：检索使用模拟向量，只能按关键词找到条目，不是真实语义检索。 |
| qa.feedback_up | 有帮助 |
| qa.feedback_down | 没有帮助 |
| common.stopped | 已停止生成。 |
| common.retry | 重试 |

## 错误码

| code | HTTP | details | 文案 key | 提示方式 | 界面 |
|---|---|---|---|---|---|
| VALIDATION_ERROR | 400 | field=email → auth.email_invalid；其余字段级 | common.error、auth.email_invalid | 字段下红字；兜底 toast | 各表单内联（J6、S33 等）；兜底走 S39 |
| VALIDATION_ERROR | 400 | resource=profile；reason=max_length* | profile.nickname_too_long | 输入框下红字 | S33 昵称 |
| VALIDATION_ERROR | 400 | resource=entry；reason=max_length* | entry.too_long | 输入框下红字 | 条目 · 超长 |
| VALIDATION_ERROR | 400 | field=jd_text | prep.jd_too_short | 输入框下红字 | 岗位卡 · JD 过短 |
| VALIDATION_ERROR | 400 | field=self_intro | prep.self_intro_limit | 输入框下红字 | J6 |
| VALIDATION_ERROR | 400 | field=company；reason=max_length* | prep.company_too_long | 输入框下红字 | 岗位卡 · 公司 |
| VALIDATION_ERROR | 400 | field=jd_text；reason=max_length* | prep.jd_too_long | 输入框下红字 | 岗位卡 · JD 过长 |
| VALIDATION_ERROR | 400 | field=title；reason=max_length* | prep.title_too_long | 输入框下红字 | 岗位卡 · 岗位名称 |
| VALIDATION_ERROR | 400 | field=book_title；reason=max_length* | conversation.book_title_too_long | 输入框下红字 | 读书会话 · 书名 |
| VALIDATION_ERROR | 400 | field=book_author；reason=max_length* | conversation.book_author_too_long | 输入框下红字 | 读书会话 · 作者 |
| VALIDATION_ERROR | 400 | reason=max_length* | common.too_long | 输入框下红字 | 各表单 · 超长 |
| TERMS_NOT_AGREED | 400 | — | auth.terms_required | 协议行下红字 | S1 / P01 |
| UNAUTHORIZED | 401 | — | common.session_expired | toast，然后回登录页 | S39 |
| FORBIDDEN | 403 | — | common.not_found | 页面空态；不透露内容是否存在 | S39 |
| ACCOUNT_DISABLED | 403 | — | auth.account_disabled | 登录页按钮下红字，按钮置灰 | S37 |
| NOT_INVITED | 403 | — | auth.not_invited | 登录页正文 | S25 |
| NOT_FOUND | 404 | — | common.not_found | 页面空态 | S39 |
| CONFLICT_NAME_EXISTS | 409 | — | space.name_exists | 输入框下红字，「创建」置灰 | S38 空间弹窗 |
| LIMIT_EXCEEDED | 409 | 空间 / 岗位卡 | space.limit、prep.job_cards_full | 新建按钮置灰 + 红字 | S1（20 个空间）、J15 |
| LIMIT_EXCEEDED | 409 | key=categories | category.limit | 新建按钮置灰 + 红字 | S40 |
| LIMIT_EXCEEDED | 409 | resource=entry | entry.limit | toast，不带小己 | 条目上限 |
| STATE_CONFLICT | 409 | — | common.error | toast，并刷新数据 | S39 |
| STATE_CONFLICT | 409 | reason=version_conflict | entry.version_conflict | 编辑区顶部红字 +「刷新」，本地草稿保留，不弹 toast | S41（P05 顶部） |
| STATE_CONFLICT | 409 | reason=redact_failed | prep.resume_redact_failed | 失败卡片 + 「重新上传」，无小己 | J14 |
| PAYLOAD_TOO_LARGE | 413 | — | upload.too_large | 上传区红字 | P06、S1、S33 |
| PAYLOAD_TOO_LARGE | 413 | POST /api/v1/me/avatar；field=file；reason=too_large | profile.avatar_too_large | 上传区红字 | S33 |
| UNSUPPORTED_FILE_TYPE | 415 | — | upload.bad_type | 上传区红字 | P06、S1 |
| SCANNED_PDF | 422 | — | upload.scanned_pdf、prep.resume_parse_failed | 上传区红字；简历用失败卡片 + 「重新上传」 | P06、S1；简历走 J21 |
| OTP_INVALID | 400 | 剩余次数 n | auth.code_wrong | 验证码框下红字 | P02 |
| OTP_EXPIRED | 400 | reason=invalidated | auth.code_invalidated | 验证码框下红字 | S1 |
| OTP_EXPIRED | 400 | — | auth.code_expired | 验证码框下红字 | S1 |
| RATE_LIMITED | 429 | — | auth.rate_limited、prep.too_fast | 红字 + 倒计时按钮 | S27；prep 用 J8 |
| QUOTA_EXCEEDED | 429 | kind | quota.exhausted | 按钮置灰 + hover 同句；已点击后才被拒（J25 确认、并发）时用 toast，旧预留保留 | S36、prep S36、J25（确认后已满） |
| EMAIL_SEND_FAILED | 502 | — | auth.send_failed | 红字 + 「重新获取」 | S26 |
| AI_UPSTREAM_ERROR | 502 | — | prep.failed、qa.interrupted、ppt.failed、ai.failed | 失败卡片 + 「重试」，不扣次数 | J5、S2（问答中断、PPT 失败） |
| AI_TIMEOUT | 504 | — | prep.failed、qa.timeout、organize.timeout | 同上；问答为用户气泡下红字 + 「重试」，只出一处 | J5、S1（整理超时）、P12（问答超时） |
| AI_CIRCUIT_OPEN | 503 | — | ai.circuit_open、prep.circuit_open | 全站 AI 入口红字，不扣次数；仅后期开启 | S35（prep 沿用） |
| FEATURE_DISABLED | 403 | feature_* | prep.coming_soon | 入口灰态；直接调用时 toast | prep 五步「即将开放」灰态 |
| RETRY_LIMIT | 429 | scope=card | prep.retry_limit_card | 「重试此步」置灰 + 红字 + 「重新生成」 | J16a |
| RETRY_LIMIT | 429 | scope=user | prep.retry_limit_user | 同上（10 读配置） | J16b |
| RETRY_EXPIRED | 409 | — | prep.retry_expired | 红字 + 「重新生成」 | J23 |
| TASK_IN_PROGRESS | 409 | 仅 phase=running | prep.task_in_progress | toast，生成中按钮禁用 | J24 |
| RESUME_UPLOAD_DISABLED | 403 | — | prep.resume_upload_disabled | 上传区换成小字；J1/J2 去掉上传引导；直接调用时 toast | J26 |
| QUOTA_EXCEEDED | 429 | key=ppt_link_reissue | ppt.link_limit | 行内提示，不用 quota.exhausted | P13 ④「下载达上限」 |
| GONE | 410 | reason=entry_closed | ppt.link_expired | 下载入口换成「重新生成」 | P13 ④「生成 7 天后」 |
| GONE | 410 | reason=file_deleted | ppt.file_deleted | 行内提示 + 「重新生成」 | P13 ④「文件已清理」 |
| GONE | 410 | 导出链接 | export.link_expired、common.expired | 行内提示 | S2 |
| EXPORT_EMPTY | 422 | — | export.empty | 行内提示 | S2 |
| INTERNAL_ERROR | 500 | — | common.error | toast | S39 |

## 仅内部

不进入公开 API，也不进入错误码映射。

| code | 说明 |
|---|---|
| RESUME_REDACT_FAILED | internal-only / removed from API（2026-10-24）。J14 改为成功响应 redact_status=failed，前端文案仍用 prep.resume_redact_failed。不进入公开错误码，只出现在日志或内部事件。 |
