export const APPROVED: readonly string[];
export const KEY_TABLES: readonly string[];
export function refuseReason(env: Record<string, string | undefined>): string | null;
export function assertReadOnly(sql: string): void;
export function readOnlySql(tables: readonly string[]): string;
export interface HealthIo {
  fetch(url: string, headers: Record<string, string>): Promise<number>;
  spawn(args: readonly string[], input: string, env: Record<string, string | undefined>): { status: number | null; stdout: string };
}
export function runHealth(env: Record<string, string | undefined>, io: HealthIo): Promise<{ code: number; text: string }>;

