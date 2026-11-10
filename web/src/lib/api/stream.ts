/**
 * SSE 解析器（FE2-疑问裁定 B6，归 FE-A）：POST /conversations/{id}/messages 的流式响应。
 * 事件：delta {text} / citations {citations[]} / card {card_type, card_payload} /
 *       done {message_id, quota_remaining, no_kb_hit, warn80} / error {code, message}
 * 断连或 abort 视为中断（服务端不计次），回调 onError({code:'INTERRUPTED'})。
 */
import { rawFetch, toApiError } from './client';
import type { ApiErrorBody } from '@/lib/errors';

export interface StreamDone {
  message_id: string;
  quota_remaining?: number;
  no_kb_hit?: boolean;
  warn80?: boolean;
}
export interface StreamHandlers {
  onDelta?: (text: string) => void;
  onCitations?: (citations: unknown[]) => void;
  onCard?: (card: { card_type: string; card_payload: unknown }) => void;
  onDone?: (done: StreamDone) => void;
  onError?: (err: ApiErrorBody | { code: 'INTERRUPTED'; message: string }) => void;
}
export interface StreamBody {
  content: string;
  retry_of?: string;
  [k: string]: unknown;
}

export function parseSseChunk(buf: string): {
  events: { event: string; data: string }[];
  rest: string;
} {
  const parts = buf.split(/\r?\n\r?\n/);
  const rest = parts.pop() ?? '';
  const events = parts
    .map((block) => {
      let event = 'message';
      const data: string[] = [];
      for (const line of block.split(/\r?\n/)) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
      }
      return { event, data: data.join('\n') };
    })
    .filter((e) => e.data !== '' || e.event !== 'message');
  return { events, rest };
}

/** 完整 JSON 原样返回。error 事件被截断时只留下能认出的 code，交给 jsonInternalError。 */
function parseEventData(event: string, data: string): Record<string, unknown> {
  if (!data) return {};
  try {
    const parsed = JSON.parse(data) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    if (event === 'error') return { code: 'INTERNAL_ERROR' };
    throw new Error('bad sse');
  }
}

export function streamMessage(
  convId: string,
  body: StreamBody,
  opts: StreamHandlers & { signal?: AbortSignal } = {},
): { abort: (reason?: unknown) => void; done: Promise<void> } {
  const ctl = new AbortController();
  // 外部 signal 的 reason（如 USER_STOP_REASON）原样传给 fetch，不丢。
  const outer = opts.signal;
  if (outer?.aborted) ctl.abort(outer.reason);
  else outer?.addEventListener('abort', () => ctl.abort(outer.reason), { once: true });
  let finished = false;
  const done = (async () => {
    try {
      const res = await rawFetch('post', '/conversations/{conversationId}/messages', {
        params: { conversationId: convId },
        body,
        signal: ctl.signal,
        headers: { Accept: 'text/event-stream' },
      });
      if (!res.ok || !res.body) {
        finished = true;
        opts.onError?.((await toApiError(res)).body);
        return;
      }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { value, done: eof } = await reader.read();
        if (eof) break;
        buf += dec.decode(value, { stream: true });
        const { events, rest } = parseSseChunk(buf);
        buf = rest;
        for (const e of events) {
          const d = parseEventData(e.event, e.data);
          if (e.event === 'delta') opts.onDelta?.(typeof d.text === 'string' ? d.text : '');
          else if (e.event === 'citations') opts.onCitations?.(Array.isArray(d.citations) ? d.citations : []);
          else if (e.event === 'card') opts.onCard?.(d as { card_type: string; card_payload: unknown });
          else if (e.event === 'done') {
            finished = true;
            opts.onDone?.(d as unknown as StreamDone);
          } else if (e.event === 'error') {
            finished = true;
            opts.onError?.(d as ApiErrorBody);
          }
        }
      }
      if (!finished) opts.onError?.({ code: 'INTERRUPTED', message: 'stream closed' });
    } catch {
      if (!finished) opts.onError?.({ code: 'INTERRUPTED', message: 'aborted' });
    }
  })();
  return { abort: (reason?: unknown) => ctl.abort(reason), done };
}
