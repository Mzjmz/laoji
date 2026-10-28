import 'server-only';
import type { GatewayRequest, GatewayResult, LLMGateway } from '@/server/llm/gateway';
import type { Llm, LlmStreamChunk } from './llm';
import { streamViaGateway } from './llm-gateway-stream';

/**
 * 生产 Llm。chat 与 stream 都把 GatewayRequest 交给 LLMGateway。
 * 场景、reasoning、重试降级、日志、熔断和首字超时都在网关内。
 */
export class GatewayChatLlm implements Llm {
  constructor(private readonly gateway: LLMGateway) {}

  chat(req: GatewayRequest): Promise<GatewayResult> {
    return this.gateway.chat(req);
  }

  stream(req: GatewayRequest): AsyncIterable<LlmStreamChunk> {
    return streamViaGateway(this.gateway, req);
  }
}
