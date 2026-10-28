import 'server-only';
import { getLlmGateway } from '@/server/llm/instance';
import { MockEmbedder } from './embed';
import { GatewayChatLlm } from './llm-gateway';
import { registerSupabaseDeps } from './repo/supabase';
import { SupabaseCoreRepo } from './repo/supabase/core';

/**
 * 注册默认 Supabase 依赖（副作用模块）。所有 kb 路由（app/api/v1 下各 route.ts）首行
 * `import '@/server/kb/deps';`，之后 getDeps(req) 才有默认实现；测试用 setDeps 注入，不导入本模块。
 */
// TODO(L1-embed): L1 网关合入 embed(texts, scene: 'embedding') 后，只把这里的 MockEmbedder 换成网关实现。
// chat 已换 GatewayChatLlm。stream 仍由适配器委托 MockLlm，后续任务再换。
registerSupabaseDeps(
  (userDb, svc, now) => new SupabaseCoreRepo(userDb, svc, now),
  new MockEmbedder(),
  new GatewayChatLlm(getLlmGateway()),
);
