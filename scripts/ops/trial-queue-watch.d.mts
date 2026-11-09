export const WATCH_SQL: string;
export function readWorkerLeaseSeconds(source: string): number | null;
export function assertWatchSql(sql: string): void;
export function backoffMs(down: boolean, interval: number): number;
export interface WorkerProbe { pid: number | null; alive: boolean; logPath: string; logMtimeMs: number | null; logSize?: number | null }
export interface WatchIo {
  now(): number;
  spawn(args: readonly string[], input: string | null): { status: number | null; stdout: string };
  readWorkerLog(): string | null; readState(): string | null; writeState(text: string): void;
  leaseSeconds?: number | null; emit?(line: string): void; sleep?(ms: number): Promise<void>;
  probeWorker?(): WorkerProbe | null;
}
export interface WatchResult { code: number; lines: string[]; down: boolean }
export function runOnce(env: Record<string, string | undefined>, io: WatchIo): WatchResult;
export function runLoop(env: Record<string, string | undefined>, io: WatchIo, opts: { once: boolean; signal?: AbortSignal }): Promise<number>;
