// 架构师 T70-01 终审补：db-lane.mjs 的类型声明（仅类型，无逻辑）。
type Gate = { ok: boolean; reason?: string; host?: string; port?: number; origin?: string };

export const HTTP_GAP: string;

export function classifySql(target?: { host?: string; port?: number }): Gate;

export function classifyHttp(env: Record<string, string | undefined>, apiPort?: number): Gate;

export function runLane(
  env: Record<string, string | undefined>,
  options: {
    mode?: string;
    target?: { host?: string; port?: number };
    apiPort?: number;
    connect: (host: string, port: number) => unknown;
    fetch: (url: string) => Promise<number>;
  },
): Promise<{ code: number; text: string }>;

export function isLegacyJwt(key: string): boolean;

export function probeHeaders(
  url: string,
  env: Record<string, string | undefined>,
): Record<string, string>;

export function realFetch(
  url: string,
  env: Record<string, string | undefined>,
): Promise<number>;
