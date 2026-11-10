import type { Ctx } from '@/server/kb/context';

/** 只补还没有 deadlineAt 的调用。bridge 提供方不拿这份截止缩短等待。 */
export function withDeadline(ctx: Ctx, deadlineAt: number): Ctx {
  const chat = ctx.llm.chat.bind(ctx.llm);
  const stream = ctx.llm.stream.bind(ctx.llm);
  return {
    ...ctx,
    llm: {
      chat: (req) => chat(req.deadlineAt == null ? { ...req, deadlineAt } : req),
      stream: (req) => stream(req.deadlineAt == null ? { ...req, deadlineAt } : req),
    },
  };
}
