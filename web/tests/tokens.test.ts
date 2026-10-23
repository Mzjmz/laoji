import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const script = path.resolve(__dirname, '../scripts/check-tokens.mjs');
const run = (src: string) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'tok-'));
  fs.writeFileSync(path.join(d, 'a.tsx'), src);
  try {
    execFileSync('node', [script, d], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
};
describe('check-tokens', () => {
  it('合法', () =>
    expect(run('<p className="text-sm rounded-pill bg-primary text-ink" />')).toBe(true));
  it.each([
    'text-lg',
    'text-xl',
    'rounded-md',
    'rounded-lg',
    'text-[13px]',
    'bg-[#123456]',
    'bg-gray-100',
    'rounded-[6px]',
  ])('拒绝 %s', (c) => expect(run(`<p className="${c}" />`)).toBe(false));
  it('拒绝非 token HEX 与字号', () => {
    expect(run('const s={color:"#123456"}')).toBe(false);
    expect(run('const s={fontSize:"18px"}')).toBe(false);
  });
});
