import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const source = fs.readFileSync(path.resolve(__dirname, '../../src/server/auth/service.ts'), 'utf8');

describe('invite gate', () => {
  it('whitelisted 前后没有 env 或 config 分支', () => {
    const at = source.indexOf('deps.store.whitelisted(email)');
    const around = source.slice(Math.max(0, at - 240), at + 240);
    expect(at).toBeGreaterThan(0);
    expect(source).not.toMatch(/APP_ENV|TRIAL_|process\.env/);
    expect(around).not.toMatch(/APP_ENV|TRIAL_|process\.env/);
    expect(around).toContain("throw new HttpError('NOT_INVITED', MSG.notInvited)");
    expect(around).toContain('logTrialInviteHint();');
    expect(around).not.toMatch(/logTrialInviteHint\([^)]/);
  });
});
