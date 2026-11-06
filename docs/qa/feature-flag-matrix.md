# 功能开关矩阵

本文只记录当前默认值。不改开关，不改 openapi，不改错误码映射。

基线是 `a7b119e630e4a69f0ce91183c2e2a7ff16aaafd6`。对照 PRD v2.7 §1.1 与 §1.4。该 PRD 不在 git 树里。种子在 `supabase/migrations/0004_config_logs_events.sql`。代码默认在 `TEST_CONFIG_KEYS` 与 `MemoryRepo`。`wechat_login_enabled` 不在测试钩子名单里。

关闭时的 HTTP 错误只有两处。押题直调是 403 `FEATURE_DISABLED`。简历新上传是 403 `RESUME_UPLOAD_DISABLED`。1b / 1d 关闭时从 prompt、输出 schema 和响应里去掉对应段，不回 403。微信登录没有接口。

灰态只用附录 F 已有键。③④⑤ 也用 `prep.coming_soon`，它们没有 `feature_*` 键，不进下表。

## 开关表

| key | default | source | public | disabled_status | disabled_code | grey_keys | openapi_op |
| --- | --- | --- | --- | --- | --- | --- | --- |
| resume_upload_enabled | true | public_config | yes | 403 | RESUME_UPLOAD_DISABLED | prep.resume_upload_disabled | POST /files |
| feature_questions_enabled | false | system_config | yes | 403 | FEATURE_DISABLED | prep.coming_soon | POST /job-cards/{jobCardId}/questions |
| feature_p1_1b_enabled | false | system_config | no | — | — | — | — |
| feature_p1_1d_enabled | false | system_config | no | — | — | — | — |
| wechat_login_enabled | false | public_config | yes | — | — | prep.coming_soon, auth.wechat_soon | — |

`public=yes` 表示 `GET /config/public` 的具名字段，并且在 `PUBLIC_CONFIG_WHITELIST` 里。`feature_questions_enabled` 的权威值在 `system_config`，公开响应只读透出，不写入 `public_config`。`feature_p1_1b_enabled` 与 `feature_p1_1d_enabled` 不进公开响应。

`—` 表示没有这一项。`grey_keys` 多个键用逗号分开。

## 关闭时

`resume_upload_enabled` 默认 true，放在 `public_config`。为 false 时 `POST /files`（purpose=resume）返回 403 `RESUME_UPLOAD_DISABLED`，页面用 `prep.resume_upload_disabled`。已有 `resume_snapshot` 仍可匹配和重新生成。`GET /files?purpose=resume` 不看这个开关。

`feature_questions_enabled` 默认 false，放在 `system_config`。不为 true 时 `POST /job-cards/{jobCardId}/questions` 返回 403 `FEATURE_DISABLED`，不预扣、不调模型。押题入口灰态，文案是 `prep.coming_soon`。直接调用时同一键走 toast。

`feature_p1_1b_enabled` 默认 false。不为 true 时不生成真相局，响应不含 `truth`。没有单独的灰态键。

`feature_p1_1d_enabled` 默认 false。不为 true 时步骤 3 只输出备战清单，响应不含 `strategy`。没有单独的灰态键。

`wechat_login_enabled` 默认 false，放在 `public_config`。一期不发微信请求。角标是 `prep.coming_soon`，点击提示是 `auth.wechat_soon`。没有关闭错误码。

## 错误码

`FEATURE_DISABLED` 与 `RESUME_UPLOAD_DISABLED` 在 openapi `x-error-codes`、`ERROR_STATUS` 和 `docs/spec/error-codes.json` 里都是 403。`x-error-codes` 写明简历上传关闭不用 `FEATURE_DISABLED`。灰态键在附录 F `COPY` 里。

`web/tests/static/feature-flag-matrix.test.ts` 只读本表、openapi、种子、`TEST_CONFIG_KEYS`、`MemoryRepo` 初值、公开配置桩和错误码映射。不一致时测试失败。
