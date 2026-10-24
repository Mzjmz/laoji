/** Stricter than a real-mode flag: this task has no live provider path. */
export const PROVIDER_KEY_NAMES = [
  'XAI_API_KEY',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'GEMINI_API_KEY',
  'GROQ_API_KEY',
  'MISTRAL_API_KEY',
  'OPENROUTER_API_KEY',
  'AZURE_OPENAI_API_KEY',
  'DEEPSEEK_API_KEY',
  'TOGETHER_API_KEY',
  'FIREWORKS_API_KEY',
] as const;

export type Env = Record<string, string | undefined>;

const OFF = new Set(['0', 'false', 'no', 'off']);

export function mockLlmEnabled(env: Env): boolean {
  const raw = env['MOCK_LLM'];
  if (typeof raw !== 'string') return false;
  const v = raw.trim().toLowerCase();
  return v.length > 0 && !OFF.has(v);
}

export function providerKeysPresent(env: Env): string[] {
  return PROVIDER_KEY_NAMES.filter((name) => {
    const v = env[name];
    return typeof v === 'string' && v.trim().length > 0;
  });
}

export type Guard =
  | { ok: true }
  | { ok: false; reason: 'mock_llm_required' }
  | { ok: false; reason: 'provider_key_present'; keys: string[] };

export function checkMockOnly(env: Env): Guard {
  if (!mockLlmEnabled(env)) return { ok: false, reason: 'mock_llm_required' };
  const keys = providerKeysPresent(env);
  if (keys.length > 0) return { ok: false, reason: 'provider_key_present', keys };
  return { ok: true };
}

/** Names only. Never include a key value. */
export function guardMessage(guard: Exclude<Guard, { ok: true }>): string {
  if (guard.reason === 'mock_llm_required')
    return 'eval runner refused: MOCK_LLM is not set';
  return `eval runner refused: provider key env is set (${guard.keys.join(', ')})`;
}
