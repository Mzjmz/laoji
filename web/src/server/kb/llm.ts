import type { GatewayRequest, GatewayResult } from '@/server/llm/gateway';
import { HttpError } from '@/server/http/respond';
import { LLMError, type ModelId, type Usage } from '@/server/llm/types';

/**
 * 可注入 LLM。chat 对齐 L1 LLMGateway.chat(GatewayRequest) → GatewayResult。
 * stream 对齐 gateway.stream 的增量（delta / done）；done 上可带 citations，
 * 供引用校验。L1 接入时用薄适配器把网关输出填进同一形状，路由不直接 new。
 */
export interface LlmCitationIn {
  entry_id: string;
  snippet?: string;
}
export type LlmStreamChunk =
  | { type: 'delta'; text: string }
  | { type: 'done'; usage: Usage; model?: ModelId; citations?: LlmCitationIn[] };

export interface Llm {
  chat(req: GatewayRequest): Promise<GatewayResult>;
  stream(req: GatewayRequest): AsyncIterable<LlmStreamChunk>;
}

export type LlmFault =
  'ok' | 'timeout' | 'circuit_open' | 'upstream' | 'cite_invalid' | 'interrupt';

const ZERO: Usage = { tokens_in: 0, tokens_cached: 0, tokens_out: 0 };
const BOGUS_ENTRY = '00000000-0000-4000-8000-000000000000';

const LLM_TEXT = {
  AI_UPSTREAM_ERROR: '模型服务出错，请重试',
  AI_TIMEOUT: '模型响应超时，请重试',
  AI_CIRCUIT_OPEN: '服务繁忙，请稍后再试',
} as const;

/** 把 LLMError 映射成 HttpError；已经是 HttpError 的原样返回。 */
export function toLlmHttpError(e: unknown): HttpError {
  if (e instanceof HttpError) return e;
  if (e instanceof LLMError) {
    if (e.message === 'user stop') return new HttpError(e.code, 'user stop');
    return new HttpError(e.code, LLM_TEXT[e.code]);
  }
  return new HttpError('AI_UPSTREAM_ERROR', LLM_TEXT.AI_UPSTREAM_ERROR);
}

interface OrganizeItem {
  title: string;
  content_md?: string;
  question?: string;
  key_points?: string[];
  tags?: string[];
}

/** 剥掉唯一外层 <<<USER>>>。里面的转义标记还原成材料原文，再按段落拆。 */
function unwrapUserFence(body: string): string {
  const open = '<<<USER>>>\n';
  const close = '\n<<<END>>>';
  if (!body.startsWith(open)) return body;
  const end = body.lastIndexOf(close);
  if (end < open.length || end + close.length !== body.length) return body;
  return body.slice(open.length, end).replace(/\\(<<<|>>>)/g, '$1');
}

function deriveOrganizeItems(req: GatewayRequest): OrganizeItem[] {
  const user = [...req.messages].reverse().find((m) => m.role === 'user')?.content ?? '';
  const allow = /^allow_split:\s*true\b/m.test(user);
  const body = unwrapUserFence(user.replace(/^allow_split:\s*(true|false)\n/, ''));
  const parts = allow
    ? body
        .split(/\n\s*\n/)
        .map((s) => s.trim())
        .filter(Boolean)
    : [body.trim()];
  const use = (parts.length ? parts : [body.trim() || '未命名']).slice(0, 20);
  return use.map((p) => {
    const line = p.split('\n')[0]?.trim() || '未命名';
    return {
      title: [...line].slice(0, 100).join(''),
      content_md: [...p].slice(0, 20000).join(''),
      key_points: [],
      tags: [],
    };
  });
}

function candidatesFrom(req: GatewayRequest): LlmCitationIn[] {
  const sys = req.messages.find((m) => m.role === 'system')?.content ?? '';
  const at = sys.indexOf('CITE_CANDIDATES:\n');
  if (at < 0) return [];
  const out: LlmCitationIn[] = [];
  for (const line of sys.slice(at + 'CITE_CANDIDATES:\n'.length).split('\n')) {
    if (!line.trim()) continue;
    const tab = line.indexOf('\t');
    const entry_id = (tab < 0 ? line : line.slice(0, tab)).trim();
    const snippet = tab < 0 ? undefined : line.slice(tab + 1);
    if (entry_id) out.push({ entry_id, snippet });
  }
  return out;
}

/**
 * 确定性 Mock。fault：ok / timeout / circuit_open / upstream / cite_invalid / interrupt。
 * citations === null 时，从系统提示的 CITE_CANDIDATES 回填（测试可改成非法 id）。
 */
export class MockLlm implements Llm {
  fault: LlmFault = 'ok';
  calls = 0;
  lastReq: GatewayRequest | null = null;
  deltas: string[] = ['根据你的笔记，', '可以这样理解。'];
  /** null = 自动引用候选；数组（含空）= 原样作为模型引用。 */
  citations: LlmCitationIn[] | null = null;
  organizeItems: OrganizeItem[] | null = null;

  private bump(req: GatewayRequest) {
    this.calls += 1;
    this.lastReq = req;
  }

  private throwFault() {
    if (this.fault === 'timeout') throw new LLMError('AI_TIMEOUT', 504, 'model timeout');
    if (this.fault === 'circuit_open')
      throw new LLMError('AI_CIRCUIT_OPEN', 503, 'daily budget circuit open');
    if (this.fault === 'upstream')
      throw new LLMError('AI_UPSTREAM_ERROR', 502, 'model upstream error');
  }

  private pickCitations(req: GatewayRequest): LlmCitationIn[] {
    if (this.fault === 'cite_invalid') return [{ entry_id: BOGUS_ENTRY, snippet: '非法引用' }];
    if (this.citations) return this.citations;
    return candidatesFrom(req);
  }

  async chat(req: GatewayRequest): Promise<GatewayResult> {
    this.bump(req);
    this.throwFault();
    if (req.scene === 'ppt_outline') {
      const user = [...req.messages].reverse().find((m) => m.role === 'user')?.content ?? '';
      const n = Number(/pages:\s*(\d+)/.exec(user)?.[1] ?? 12);
      const pages = Math.min(30, Math.max(3, Number.isFinite(n) ? n : 12));
      const outline = Array.from({ length: pages }, (_, i) => ({
        title: `第${i + 1}页`,
        points: ['要点一', '要点二'],
      }));
      return {
        content: JSON.stringify(outline),
        model: 'grok-4.7',
        attempts: 1,
        usage: { ...ZERO },
        cost_usd: 0,
      };
    }
    const items = this.organizeItems ?? deriveOrganizeItems(req);
    return {
      content: JSON.stringify({ items }),
      model: 'grok-4.3',
      attempts: 1,
      usage: { ...ZERO },
      cost_usd: 0,
    };
  }

  async *stream(req: GatewayRequest): AsyncIterable<LlmStreamChunk> {
    this.bump(req);
    if (this.fault === 'interrupt') {
      yield { type: 'delta', text: this.deltas[0] ?? '半' };
      throw new LLMError('AI_UPSTREAM_ERROR', 502, 'model upstream error');
    }
    this.throwFault();
    for (const text of this.deltas) yield { type: 'delta', text };
    yield {
      type: 'done',
      usage: { ...ZERO },
      model: 'grok-4.3',
      citations: this.pickCitations(req),
    };
  }
}
