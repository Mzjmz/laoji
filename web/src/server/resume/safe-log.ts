import { isForbiddenLogField, isSensitiveLogValue } from '@/server/http/log-redact';

// BE-6 日志：开发规范 §8，只记 user_id、request_id、任务 ID、错误码、耗时、计数。
// 白名单外的键一律丢弃。手机、邮箱、校验通过的身份证和长于 64 字的字符串整段丢掉，不改短字段的截断格式。

export type LogFields = Partial<
  Record<
    | 'user_id'
    | 'request_id'
    | 'upload_file_id'
    | 'task'
    | 'code'
    | 'step'
    | 'ms'
    | 'redacted_count'
    | 'reason',
    string | number | null
  >
>;
const ALLOWED = new Set([
  'user_id',
  'request_id',
  'upload_file_id',
  'task',
  'code',
  'step',
  'ms',
  'redacted_count',
  'reason',
]);
export type LogSink = (line: string) => void;

export function makeLogger(sink: LogSink = (l) => console.info(l)) {
  return (event: string, fields: LogFields = {}): void => {
    const safe: Record<string, string | number | null> = {};
    for (const [k, v] of Object.entries(fields)) {
      if (!ALLOWED.has(k) || isForbiddenLogField(k) || v === undefined) continue;
      if (typeof v === 'string') {
        if (isSensitiveLogValue(v)) continue;
        safe[k] = v.slice(0, 64);
      } else {
        safe[k] = v;
      }
    }
    const name = isSensitiveLogValue(event) ? 'dropped' : event.slice(0, 64);
    sink(JSON.stringify({ event: name, ...safe }));
  };
}
export type Logger = ReturnType<typeof makeLogger>;
