export const DEFAULT_BUILD_BIN: string;
export const DEFAULT_BUILD_ARGS: readonly string[];
export const DEFAULT_WT_DIR: string;
export const BUILD_SPAWN_OPTIONS: { windowsHide: true; detached: false; shell: false };
export const POLL_MIN_SECONDS: number;
export const POLL_MAX_SECONDS: number;
export const JOB_LIMIT_MS: number;
export const COMPLETE_MAX_ATTEMPTS: number;
export const COMPLETE_LIMIT_MS: number;
export const DEFAULT_DEV_SLOTS: number;

export interface LogEntry {
  job_id?: unknown;
  status?: unknown;
}

export interface ClaimJob {
  id?: string;
  kind?: string;
  attempts?: number;
  expires_at?: string;
  payload_redacted?: unknown;
}

export interface RunBuildContext {
  signal: AbortSignal;
}

export interface Spawned {
  stdout?: NodeJS.ReadableStream | null;
  stderr?: NodeJS.ReadableStream | null;
  kill: () => void;
  on: (event: 'exit', listener: (code: number | null) => void) => void;
}

export type SpawnLike = (
  bin: string,
  args: string[],
  options: {
    windowsHide: boolean;
    detached: boolean;
    shell: boolean;
    cwd: string;
    stdio: ['ignore', 'pipe', 'pipe'];
  },
) => Spawned;

export interface WorkerOptions {
  env?: Record<string, string | undefined>;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  slotsBusy?: () => Promise<number>;
  runBuild?: (job: ClaimJob, ctx: RunBuildContext) => Promise<unknown>;
  log?: (entry: LogEntry) => void;
  signal?: AbortSignal;
  spawn?: SpawnLike;
  wtDir?: string;
}

export function backoffSeconds(step: number): number;
export function resolveBuildArgs(
  env: Record<string, string | undefined>,
  prompt: string,
  cwd: string,
): string[];
export function countTasklistImages(text: string): number;
export function ownChildCount(): number;
export function defaultSlotsBusy(): Promise<number>;
export function findBridgePii(value: unknown): 'phone' | 'email' | 'idcard' | null;
export function safeJobId(id: unknown): string | null;
export function completeDelayMs(step: number, rand?: number): number;
export function formatLogLine(entry: LogEntry): string;
export function completeJob(
  fetchImpl: (
    url: string,
    init: { method: string; headers: Record<string, string>; body: string },
  ) => Promise<{ status: number }>,
  url: string,
  headers: Record<string, string>,
  outcome: { ok: boolean; result?: unknown; error?: string },
  sleep: (ms: number) => Promise<void>,
  signal: AbortSignal | undefined,
  log: (entry: LogEntry) => void,
  jobId: string,
  clock?: () => number,
): Promise<{ exit?: number }>;
export function schemaOf(job: ClaimJob): unknown;
export function lastTopLevelJson(text: string): unknown;
export function taskFileText(job: ClaimJob): string;
export function createRunBuild(
  options?: WorkerOptions,
): (job: ClaimJob, ctx: RunBuildContext) => Promise<unknown>;
export function runWorker(options?: WorkerOptions): Promise<{ exit: number }>;
