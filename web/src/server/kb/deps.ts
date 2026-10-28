import 'server-only';
import { getLlmGateway } from '@/server/llm/instance';
import { GatewayEmbedder } from './embed-gateway';
import { GatewayChatLlm } from './llm-gateway';
import { registerSupabaseDeps } from './repo/supabase';
import { SupabaseCoreRepo } from './repo/supabase/core';

/**
 * 注册默认 Supabase 依赖（副作用模块）。所有 kb 路由（app/api/v1 下各 route.ts）首行
 * `import '@/server/kb/deps';`，之后 getDeps(req) 才有默认实现；测试用 setDeps 注入，不导入本模块。
 */
// chat 与 stream 都走 GatewayChatLlm，embed 走 GatewayEmbedder，三者共用 getLlmGateway()。
// 生产缺 XAI_API_KEY 时 getLlmGateway 在本模块加载时抛错。
const gateway = getLlmGateway();
registerSupabaseDeps(
  (userDb, svc, now) => new SupabaseCoreRepo(userDb, svc, now),
  new GatewayEmbedder(gateway),
  new GatewayChatLlm(gateway),
);
