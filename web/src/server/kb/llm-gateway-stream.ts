import 'server-only';
import type { GatewayRequest, LLMGateway } from '@/server/llm/gateway';
import { LLMError, type ModelId, type Usage } from '@/server/llm/types';
import type { LlmCitationIn, LlmStreamChunk } from './llm';

/** 越界 [n]。messages.ts 整组 cite_invalid。与 MockLlm 的非法 id 相同。 */
export const UNPASSED_ENTRY_ID = '00000000-0000-4000-8000-000000000000';

const ENTRY_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function citeCandidatesFrom(req: GatewayRequest): LlmCitationIn[] {
  const sys = req.messages.find((m) => m.role === 'system')?.content ?? '';
  const at = sys.indexOf('CITE_CANDIDATES:\n');
  if (at < 0) return [];
  const out: LlmCitationIn[] = [];
  for (const line of sys.slice(at + 'CITE_CANDIDATES:\n'.length).split('\n')) {
    if (!line.trim()) break;
    const tab = line.indexOf('\t');
    const entry_id = (tab < 0 ? line : line.slice(0, tab)).trim();
    if (!ENTRY_ID.test(entry_id)) break;
    out.push({ entry_id });
  }
  return out;
}

export function citationsFromMarkers(
  answer: string,
  candidates: readonly LlmCitationIn[],
): LlmCitationIn[] {
  if (!candidates.length) return [];
  const marks = [...answer.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1]));
  if (!marks.length) return [];
  const unique = [...new Set(marks)].sort((a, b) => a - b);
  return unique.map((n) => ({
    entry_id: (n >= 1 ? candidates[n - 1]?.entry_id : undefined) ?? UNPASSED_ENTRY_ID,
  }));
}

export async function* streamViaGateway(
  gateway: LLMGateway,
  req: GatewayRequest,
): AsyncIterable<LlmStreamChunk> {
  const candidates = citeCandidatesFrom(req);
  let answer = '';
  let done: { usage: Usage; model?: ModelId } | null = null;
  for await (const chunk of gateway.stream(req)) {
    if (chunk.type === 'delta') {
      answer += chunk.text;
      yield { type: 'delta', text: chunk.text };
    } else {
      done = { usage: chunk.usage, model: chunk.model };
    }
  }
  if (!done) throw new LLMError('AI_UPSTREAM_ERROR', 502, 'model upstream error');
  const citations = citationsFromMarkers(answer, candidates);
  yield { type: 'done', usage: done.usage, model: done.model, citations };
}
