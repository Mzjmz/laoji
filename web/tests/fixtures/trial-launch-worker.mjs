import fs from 'node:fs';

const out = process.env.LAOJI_TRIAL_FIXTURE_OUT;
const log = process.env.LAOJI_TRIAL_FIXTURE_LOG;
if (out) {
  fs.writeFileSync(out, JSON.stringify({
    provider: process.env.LLM_PROVIDER,
    app: process.env.APP_ENV,
    otp: process.env.AUTH_USE_SUPABASE_OTP,
    prep: process.env.PREP_REPO,
    ppt: process.env.PPT_REPO,
    embed: process.env.EMBEDDING_PROVIDER,
    url: process.env.LLM_BRIDGE_URL ? 'set' : '',
    token: process.env.LLM_BRIDGE_TOKEN ? 'set' : '',
    slots: process.env.BRIDGE_DEV_SLOTS,
    wt: process.env.BRIDGE_WT_DIR,
    mocking: process.env.NEXT_PUBLIC_API_MOCKING ?? '',
    base: [process.env.XAI_BASE_URL, process.env.OPENAI_BASE_URL, process.env.DEEPSEEK_BASE_URL].filter(Boolean).join(','),
    key: process.env.XAI_API_KEY ? 'set' : '',
    temp: process.env.TEMP,
    tmp: process.env.TMP,
  }));
}
if (log) fs.appendFileSync(log, '{"job_id":null,"status":"idle"}\n');
setInterval(() => {}, 1000);

export function ownChildCount() {
  return 0;
}
export function defaultSlotsBusy() {
  return Promise.resolve(ownChildCount());
}
