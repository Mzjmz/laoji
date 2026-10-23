// BE-6 同步计时：解析 60s、脱敏 30s（技术方案 §9.1）
export const PARSE_TIMEOUT_MS = 60_000;
export const REDACT_TIMEOUT_MS = 30_000;

export class StepTimeoutError extends Error {
  constructor(readonly step: 'parse' | 'redact') {
    super(`${step} timeout`);
  }
}

export async function withTimeout<T>(
  step: 'parse' | 'redact',
  ms: number,
  run: () => Promise<T> | T,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new StepTimeoutError(step)), ms);
  });
  try {
    return await Promise.race([Promise.resolve().then(run), timeout]);
  } finally {
    clearTimeout(timer);
  }
}
