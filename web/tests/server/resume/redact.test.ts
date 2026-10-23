import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  experienceUnchanged,
  idChecksumOk,
  readSkipFromEnv,
  redact,
  residual,
} from '@/server/resume/redact';

const FX = path.resolve(__dirname, '../../fixtures/resume');
const sample = fs.readFileSync(path.join(FX, 'resume-redact-sample.md'), 'utf8');
const expected = fs.readFileSync(path.join(FX, 'resume-redact-expected.md'), 'utf8');

describe('BE-6 脱敏规则引擎', () => {
  const r = redact(sample);
  it('AC-09-29 样本输出与 expected 完全一致', () => expect(r.text).toBe(expected));
  it('AC-09-29 经历区逐字差异为 0', () =>
    expect(experienceUnchanged(sample, r.text, r.fullName)).toEqual([]));
  it('兜底残留为 0，redacted_count>0', () => {
    expect(residual(r.text)).toBe(0);
    expect(r.count).toBeGreaterThan(0);
  });
  it('身份证校验位：合法替换，非法 18 位保留', () => {
    expect(idChecksumOk('310115199506121234')).toBe(true);
    expect(r.text).toContain('310115199506121230');
  });
  it('同姓同事、公司地址、GitHub、工号、金额保留', () => {
    for (const s of [
      '张磊、张晓梅',
      '博云路 2 号',
      'https://github.com/zhangwei-dev/flink-cdc-tools',
      'E2019031512',
      '¥1,200,000',
      'QPS 120000',
    ])
      expect(r.text).toContain(s);
  });
  it('兜底：NFKC 全角数字 + 短横/空格分隔仍能拦截', () => {
    expect(residual('联系：１３８-００１３-８０００')).toBeGreaterThan(0);
    expect(residual('电话 138 0013 8000')).toBeGreaterThan(0);
    expect(residual('ｍａｉｌ：ａ＠ｂ．ｃｏｍ')).toBeGreaterThan(0);
    expect(residual('批次 310115199506121230')).toBe(0);
  });
  it('AC-09-27 MOCK_REDACT_SKIP 跳过后兜底命中', () => {
    for (const k of ['phone', 'email', 'idcard'] as const)
      expect(residual(redact(sample, { skip: [k] }).text)).toBeGreaterThan(0);
  });
  it('MOCK_REDACT_SKIP 只在 TEST_HOOKS_ENABLED 时生效', () => {
    expect(readSkipFromEnv({ MOCK_REDACT_SKIP: 'phone' })).toEqual([]);
    expect(
      readSkipFromEnv({ TEST_HOOKS_ENABLED: '1', MOCK_REDACT_SKIP: 'phone,email,bogus' }),
    ).toEqual(['phone', 'email']);
  });
});
