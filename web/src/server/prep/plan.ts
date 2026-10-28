import type { GatewayRequest } from '@/server/llm/gateway';
import type { Ctx } from '@/server/kb/context';
import {
  buildPlanRequest,
  type PlanSource,
  type PrepFeatureSnapshot,
} from '@/server/prep/truth-strategy';

/** 步骤 3。只把拆解和匹配缺口交给 job_plan，清单 id 由落库层写。不计次。 */
export function planPrepChecklist(
  ctx: Ctx,
  input: { source: PlanSource; flags: PrepFeatureSnapshot; job_card_id?: string },
) {
  const built = buildPlanRequest(input.source, input.flags);
  const req: GatewayRequest = {
    scene: 'job_plan',
    step: built.step,
    user_id: ctx.userId,
    job_card_id: input.job_card_id,
    reasoning: 'low',
    expect_json: true,
    counted: false,
    messages: built.messages,
    json_schema: built.json_schema,
  };
  return ctx.llm.chat(req);
}
