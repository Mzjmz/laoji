import 'server-only';
import type { GatewayRequest, GatewayResult, LLMGateway } from '@/server/llm/gateway';
import { MockLlm, type Llm, type LlmStreamChunk } from './llm';

/**
 * 生产 Llm。chat 把 GatewayRequest 原样交给 LLMGateway（场景、reasoning、重试降级、日志、熔断都在网关内）。
 * stream 仍委托 MockLlm，换 gateway.stream 是后续任务。
 */
export class GatewayChatLlm implements Llm {
  constructor(
    private readonly gateway: LLMGateway,
    private readonly streamFallback: MockLlm = new MockLlm(),
  ) {}

  chat(req: GatewayRequest): Promise<GatewayResult> {
    return this.gateway.chat(req);
  }

  stream(req: GatewayRequest): AsyncIterable<LlmStreamChunk> {
    return this.streamFallback.stream(req);
  }
}
