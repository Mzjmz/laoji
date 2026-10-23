import 'server-only';

/**
 * service_role 客户端注入点。
 * L3 的统一客户端（getServiceClient / @supabase/supabase-js）尚未合入本分支。
 * 合入后替换本文件；调用方仍从这里取客户端。未注入时返回 null，限流回落内存实现。
 */
export interface ServiceRpcClient {
  rpc(
    fn: string,
    args: Record<string, unknown>,
  ): PromiseLike<{
    data: unknown;
    error: { message: string } | null;
  }>;
}

let injected: ServiceRpcClient | null = null;

export function setServiceClient(client: ServiceRpcClient | null): void {
  injected = client;
}

export function getServiceClient(): ServiceRpcClient | null {
  return injected;
}
