export type DriftInit = {
  method: 'GET';
  headers: Record<string, string>;
  redirect: 'error';
};

export type DriftResponse = { status: number; body: string };

export function runDrift(
  env: Record<string, string | undefined>,
  fetchImpl: (url: string, init: DriftInit) => Promise<DriftResponse>,
): Promise<{ code: number; text: string }>;

export function realFetch(url: string, init: DriftInit): Promise<DriftResponse>;
