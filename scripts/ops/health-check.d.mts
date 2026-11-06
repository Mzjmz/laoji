export const KEY_TABLES: readonly string[];

export function checkHttpUrl(
  raw: string,
  apiPort: string | number,
): { ok: true; origin: string } | { ok: false; reason: string };

export function checkDbUrl(
  raw: string,
  dbPort: string | number,
): { ok: true } | { ok: false; reason: string };

export function dockerHostOk(value: string | undefined): boolean;

export function parseConfig(
  text: string,
): { projectId: string; apiPort: string; dbPort: string } | null;

export function fileVersions(
  names: readonly string[],
): { ok: true; versions: string[]; head: string } | { ok: false };

export function compareHeads(
  expected: readonly string[],
  appliedRaw: readonly string[],
): { ok: true; reason?: undefined } | { ok: false; reason: string };

export function assertSqlLines(sql: string): void;

export function readOnlySql(tables: readonly string[]): string;

export function parseQuery(
  stdout: string,
): { ok: true; versions: string[]; tables: string[] } | { ok: false };

export function portsLookLocal(stdout: string, dbPort: string | number): boolean;

export interface CheckIo {
  configPath: string;
  readText(file: string): string;
  listMigrations(): string[];
  fetch(url: string): Promise<number>;
  spawn(
    args: readonly string[],
    input: string | null,
  ): { status: number | null; stdout: string };
}

export interface CheckOptions {
  dry?: boolean;
}

export function runCheck(
  env: Record<string, string | undefined>,
  io: CheckIo,
  options?: CheckOptions,
): Promise<{ code: number; text: string }>;
