# 老己 LLM 网关（BE-3）

独立 TypeScript（ESM、strict）模块，vitest 测试。不调用真实 xAI。生产（`isNonProdAppEnv` 为假）缺少 `XAI_API_KEY` 时 `providerFromEnv()` 直接抛错，不退回 MockProvider。dev/test/CI（`APP_ENV` 恰好 `staging` 或 `dev`，且 `VERCEL_ENV` 不是 `production`）无密钥，或 `LLM_MODE=mock`，用 MockProvider。旧变量 `LLM=mock` 已删除。NODE_ENV 不参与判断。

## 用法
```ts
import { LLMGateway, ConfigProvider, providerFromEnv, PgLogWriter } from './src/index.js';
const gw = new LLMGateway({
  provider: providerFromEnv(),                       // XAI_API_KEY 只放请求头，不进日志
  config: new ConfigProvider(systemConfigSource), // 标准 5s，上限 60s
  log: new PgLogWriter(serviceRoleSql),
  events: new PgEventWriter(serviceRoleSql),           // 熔断事件 llm_circuit_open
});
const r = await gw.chat({ scene: 'job_analyze', step: 1, messages, user_id, job_card_id, expect_json: true });
for await (const c of gw.stream({ scene: 'qa', messages })) { /* SSE 透传 c.text */ }
const e = await gw.embed(['条款一', '条款二'], 'embedding', { user_id }); // 1024 维，model = xai:v1@1024
```
失败统一抛 `LLMError`：`AI_UPSTREAM_ERROR` 502 / `AI_TIMEOUT` 504 / `AI_CIRCUIT_OPEN` 503。

生产单例是 `instance.ts` 的 `getLlmGateway()`：`providerFromEnv()`，配置经 `TestOverlayConfigSource` 读 `system_config`，调用日志与熔断事件写 `llm_call_log` / `event`。业务 `Llm.chat` 与 `Llm.stream` 由 `kb/llm-gateway.ts` 的 `GatewayChatLlm` 转发到 `gateway.chat` / `gateway.stream`。回答里的 `[n]` 按本次传入模型的知识库条目顺序（从 1 起）收成引用，再交 `messages.ts` 校验。业务向量由 `kb/embed-gateway.ts` 的 `GatewayEmbedder` 把 `embed(texts, 'embedding')` 交给同一单例，`model` 取 `embed_routes.embedding`（`xai:v1@1024`）。`deps.ts` 在加载时调用 `getLlmGateway()`，所以生产缺 `XAI_API_KEY` 会在网关加载时失败。dev/test 无密钥，或 `LLM_MODE=mock`，单例用 MockProvider。密钥不进代码、日志或测试。

## 规则
- 路由默认值见 `src/config.ts`，可用 `system_config.model_routes`（按 scene 部分覆盖）、`price_table`、`llm_max_retries`（≤2）、`circuit_enabled`、`daily_budget_usd` 覆盖。
- grok-4.7 永远发 `reasoning_effort=low`，传别的值也会被改成 low。
- 重试：4.3 场景同模型指数退避（1s、2s + 抖动，429 按 Retry-After）；4.7 场景首败立即降级 4.3，再退避重试 4.3 一次。总调用 ≤3。4xx（除 429）不重试。`expect_json` 时非法 JSON 视为可重试。
- 流式：首个 delta 发出前失败可重试；发出后出错不重试，日志 error 记 `interrupted:*`。
- 每次尝试写一行 llm_call_log（成本按 price_table，USD/百万 token），含 `job_card_id`、`attempt`（迁移 0008）。
- 熔断（circuit_enabled 且当日花费 ≥ daily_budget_usd）：抛 AI_CIRCUIT_OPEN，**不写 llm_call_log**，写 event `llm_circuit_open`（props：spent_usd、budget_usd、day），同一上海自然日每 5 分钟最多 1 条（按实例节流）。
- 配置缓存：**标准 5 秒**（技术方案钩子 12）；AC-16-1 的 60 秒是验收上限，不是目标值。`invalidateConfigCaches()` 可立即清空本实例全部配置缓存，测试钩子 12 带 `flush_cache=true` 时调用；Vercel 多实例下其他实例仍最多 5 秒延迟。
- 配置读取经 `server/testConfig` 的 `TestOverlayConfigSource` 时，TEST_HOOKS_ENABLED 关闭（或 prod）即完全忽略测试覆盖。
- 测试钩子：`TEST_HOOKS_ENABLED=true` 时 `MOCK_LLM_FAULT=timeout|5xx|malformed`（只认这三个；旧别名 `error`、`bad_json` 已删除），可写 `job_match:timeout`。embed 走同一钩子，仍须 testHooksActive 白名单；生产或未设 APP_ENV 不注入。
- embed：场景 `embedding`，模型 `xai:v1@1024`，维度必须 1024。单批上限 `EMBED_BATCH_MAX`（64）。空数组或超批抛 `EmbedInputError`，不打上游、不写日志。同模型重试（无 4.7 降级），总调用 ≤3。维度不符按 malformed 重试。成本只按 input token（`DEFAULT_EMBED_PRICES`，默认 $1.25/百万，公开价未知，按 grok-4.3 输入价上界估）。日志字段与 chat 相同，`reasoning` 为 null，不记原文。熔断规则与 chat 相同。上游请求 `POST /v1/embeddings`，body 的 model 与 dimensions 取自 `EMBEDDING_UPSTREAM`（`xai:v1@1024` → model `v1`、dimensions 1024）。未知产品 id 抛错，不打上游。

## 测试
web 目录 `pnpm test`（vitest，用例在 `tests/server/llm/`）、`pnpm typecheck`。

## 风险
| 编号 | 风险 | 处理 |
|---|---|---|
| R11 | `max_tokens` 是否同时限制 grok-4.7 的推理 token（reasoning tokens 是否计入上限、会否导致输出被截断） | 待联调实测（xAI 充值后用低成本样本测）；结果回填路由 max_tokens |

## 已解决
1. `llm_call_log.job_card_id`、`attempt` 由 0008 新增，PgLogWriter 已落库。
2. 配置缓存口径：5 秒标准，60 秒验收上限。
3. `system_config` 由 0008 补种 `model_routes`、`llm_max_retries`、`llm_timeout_ms`（按场景 jsonb）、`entries_max=null`（不设硬顶，on conflict do nothing）。
