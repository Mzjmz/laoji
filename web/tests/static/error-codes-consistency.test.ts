/**
 * T52-02：MSW / respond.ts / openapi 错误码状态一致。只读扫描。
 * 已知例外在 web/scripts/error-code-allowlist.ts。不改 handlers.ts。
 */
import { describe, expect, it } from 'vitest';
import { checkErrorCodes, formatMarkdown } from '../../scripts/check-error-codes';

describe('error-code consistency (MSW vs server vs openapi)', () => {
  it('T52-02：MSW / respond.ts / openapi 错误码状态不一致项均在 allowlist', () => {
    const report = checkErrorCodes();
    const markdown = formatMarkdown(report);
    expect(Object.keys(report.xErrorCodes).length).toBeGreaterThan(0);
    expect(Object.keys(report.respond).length).toBeGreaterThan(0);
    expect(report.mswCalls.length).toBeGreaterThan(0);
    expect(report.leftover, markdown).toEqual([]);
    expect(report.unusedAllowlist, markdown).toEqual([]);
  });
});
