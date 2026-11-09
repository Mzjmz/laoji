export const BOSS_BASELINE: { readonly categories: number; readonly spaces: number; readonly conversations: number; readonly events: number; readonly llm_call_log: number; readonly quota_usage: number; readonly bridge_jobs: number };
export function assertReadOnly(sql: string): void;
export function readSql(bossEmail: string, jobIds: readonly string[]): string;
export function parseTagged(stdout: string): { ok: boolean; counts: Record<string, number>; bridges: { id: string; status: string; createdAt: string }[]; bridgeIds: string[]; open: number; objects: string[]; rows: string[]; auth: string[]; prefix: Record<string, number> };
export function reportFromPsql(stdout: string, ctx: { phase: 'list' | 'verify'; jobIds: readonly string[]; windowStart: string; windowEnd: string; snapshot: { counts: Record<string, number>; bridgeJobIds: readonly string[] } }): { safe: boolean; text: string };
