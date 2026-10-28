import 'server-only';
import { DEFAULT_EMBED_ROUTES } from '@/server/llm/config';
import type { LLMGateway } from '@/server/llm/gateway';
import type { Embedder } from './embed';

/**
 * 生产 Embedder。model 取 embed_routes.embedding（xai:v1@1024）。
 * embed 把 texts 和场景 embedding 交给 LLMGateway.embed，返回向量。
 * 网关错误（含维度不符）原样抛出：writeEntryEmbedding 计入失败次数，满 3 次 failed；
 * search 走原有降级。这里不吞错误。
 */
export class GatewayEmbedder implements Embedder {
  readonly model = DEFAULT_EMBED_ROUTES.embedding.model;

  constructor(private readonly gateway: LLMGateway) {}

  async embed(texts: string[], scene: 'embedding'): Promise<number[][]> {
    const result = await this.gateway.embed(texts, scene);
    return result.vectors;
  }
}
