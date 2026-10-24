// BE-6 日志：开发规范 §8，只记 user_id、request_id、任务 ID、错误码、耗时、计数；白名单外的键一律丢弃，字符串截断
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
      if (!ALLOWED.has(k) || v === undefined) continue;
      safe[k] = typeof v === 'string' ? v.slice(0, 64) : v;
    }
    sink(JSON.stringify({ event: event.slice(0, 64), ...safe }));
  };
}
export type Logger = ReturnType<typeof makeLogger>;
