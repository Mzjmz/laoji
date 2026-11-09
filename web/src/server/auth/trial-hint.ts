const LOCAL_SUPABASE = 'http://127.0.0.1:55321';

type HintEnv = { APP_ENV?: string; SUPABASE_URL?: string };

/** Dev-only log. The line is fixed and does not include the email. */
export function logTrialInviteHint(
  env?: HintEnv,
  sink: (line: string) => void = (line) => {
    console.info(line);
  },
): void {
  const source: HintEnv = env ?? {
    APP_ENV: process.env.APP_ENV,
    SUPABASE_URL: process.env.SUPABASE_URL,
  };
  let url = (source.SUPABASE_URL ?? '').trim();
  if (url.endsWith('/')) url = url.slice(0, -1);
  if (source.APP_ENV !== 'dev' || url !== LOCAL_SUPABASE) return;
  sink('hint: trial.mjs --invite');
}
