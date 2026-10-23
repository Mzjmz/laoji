import 'server-only';
import { registerSupabaseDeps } from './repo/supabase';
import { SupabaseCoreRepo } from './repo/supabase/core';

/**
 * 注册默认 Supabase 依赖（副作用模块）。所有 kb 路由（app/api/v1 下各 route.ts）首行
 * `import '@/server/kb/deps';`，之后 getDeps(req) 才有默认实现；测试用 setDeps 注入，不导入本模块。
 */
registerSupabaseDeps((userDb, svc, now) => new SupabaseCoreRepo(userDb, svc, now));
