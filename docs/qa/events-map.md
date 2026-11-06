# 前端事件地图

`web/src/lib/track.ts` 的 `FRONTEND_EVENTS` 共 15 个事件。本表把每一项对到页面和组件或 hook。名字与 props 以这份白名单为准，不新增事件，不改服务端 `whitelist.ts`。

`wired` 表示 `web/src` 里至少有一处 `track('事件名')`。没有调用点的行标 `missing` 或 `awaiting`。已知的两处缺口留给本批后续单，见文末 Missing。

静态扫描：`web/tests/static/frontend-events-map.test.ts`。它用 TypeScript AST 看 `web/src` 里 callee 标识符为 `track` 的调用。第一参必须是字符串字面量或无插值模板，并且属于白名单。注释、`function track` 定义、`obj.track(...)` 不算调用点。

## Map

| event | status | page | component / hook | props |
|---|---|---|---|---|
| page_view | wired | 全站。根布局 `Providers` 在 `ready` 后上报一次，`page` 为当时的 `location.pathname`。效果依赖只有 `ready`，之后的客户端换路由不再上报。 | `web/src/app/providers.tsx` `Providers` | page |
| login_click | wired | P02。`EmailLoginDialog` 提交验证时进入 `useLogin`。`method` 为 email。 | `web/src/app/login/_components/use-login.ts` `useLogin` | method |
| login_success | wired | P02。验证成功并 dispatch `VERIFY_OK` 之后。`method` 为 email。 | `web/src/app/login/_components/use-login.ts` `useLogin` | method |
| login_fail | wired | P02。只在捕获到 `ApiError` 时上报，`fail_reason` 为 `e.code`。其他错误不上报。 | `web/src/app/login/_components/use-login.ts` `useLogin` | fail_reason |
| wechat_login_placeholder_click | wired | P01 `/login`。点击微信按钮，不发登录请求。调用点传入 page 与 device。`is_new_visitor` 由 `track` 在白名单含该键时从 `common()` 补上。 | `web/src/app/login/_components/LoginScreen.tsx` `LoginScreen` | page、device、is_new_visitor |
| onboarding_complete | wired | P03 `/onboarding`。`completeOnboarding` 成功后上报。`STATE_CONFLICT` 直接进入知识库，不上报。 | `web/src/app/onboarding/_components/OnboardingScreen.tsx` `OnboardingScreen` | roles、skipped |
| search | wired | P07 `/knowledge/search`。`SearchScreen` 使用 `useSearch`。只在 offset 为 0 且请求成功时上报。翻页、缓存命中、失败不上报。不含检索词。 | `web/src/lib/knowledge/search-query.ts` `useSearch` | mode、result_count、latency_ms |
| qa_feedback | wired | P12 `/chat`。赞或踩的 PUT 成功后上报。取消和失败不上报。聊天没有岗位卡，`job_card_id` 为 null。P08 `AskPanel` 与 P13 `ReadingScreen` 只调 `setFeedback`，不调用 `track`。 | `web/src/app/chat/_components/ChatThread.tsx` `ChatThread` | value、answer_id、job_card_id |
| question_expand | wired | `/prep/questions`（源码注释 prep-03）。`QuestionRow` 在展开且题目有 category 时上报。收起不上报。 | `web/src/components/prep/QuestionsView.tsx` `QuestionRow` | category |
| question_mark | wired | `/prep/questions`（源码注释 prep-03）。PATCH 成功后上报。失败会回滚本地状态，不上报。 | `web/src/components/prep/QuestionsView.tsx` `QuestionsView` | status |
| checklist_item_check | wired | `/prep/match`。只在勾选变为 done、且本卡这次会话还没报过该 item 时上报。取消勾选不上报。 | `web/src/components/prep/CardStage.tsx` `CardStage` | job_card_id、checklist_item_id |
| checklist_to_entry | wired | `/prep/match`。点击「去补笔记」时上报。 | `web/src/components/prep/MatchView.tsx` `MatchView` | job_card_id、checklist_item_id |
| ppt_step_enter | wired | P13 `/reading` 里的 PPT 面板。`state.step` 变化时上报，包括第一次进入当前步。 | `web/src/components/ppt/PptPanel.tsx` `PptPanel` | step |
| quota_blocked_click | awaiting | 待 T54-04。计划接在岗位解析 `/prep`（key `jobprep`）、押题 `/prep/questions`（key `questions_daily`）、P13 PPT 生成（key `ppt_daily`）、P06 AI 整理（key `organize_daily`）。次数没用尽的点击不报。即将开放的灰步不报。当前这些按钮在次数用尽时是 disabled，没有 `track` 调用。 | 无调用点。计划文件：`web/src/components/prep/CardStage.tsx`、`web/src/components/prep/QuestionsView.tsx`、`web/src/components/ppt/GenerateStep.tsx`、`web/src/app/knowledge/_components/EntryDrawer.tsx` | key |
| achievement_placeholder_click | awaiting | 待 T54-05。知识库左栏「知识园丁」（P04、P05、P06、P08 的 `SpaceNav`）和设置账号页「成就墙」（P14 `/settings`）。 | 无调用点。计划接在 `web/src/components/achievement/AchievementSoon.tsx` `AchievementSoon`。当前卡片没有按钮，不请求成就接口。 | position |

## Missing

白名单里没有 `track('…')` 调用点的事件。状态只写 `missing` 或 `awaiting`。`awaiting` 的 follow-up 写本批后续单号。

| event | status | follow-up |
|---|---|---|
| quota_blocked_click | awaiting | T54-04 |
| achievement_placeholder_click | awaiting | T54-05 |
