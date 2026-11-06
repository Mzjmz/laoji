import { describe, expect, it } from 'vitest';
import {
  idChecksumOk,
  maskPiiCounted,
  maskPiiPlaceholders,
  residual,
} from '@/server/resume/redact';

/** 与 redact.test.ts 同一对校验位：合法替换，非法 18 位保留。虚构号码，不是真实证件。 */
const ID_OK = '310115199506121234';
const ID_BAD = '310115199506121230';
const PHONE = '13800138000';
const EMAIL = 'probe.user@fictional.test';

describe('maskPiiPlaceholders 现有规则', () => {
  it('手机、+86、空格和短横换成 [手机]', () => {
    expect(maskPiiPlaceholders(`电话 ${PHONE}`)).toBe('电话 [手机]');
    expect(maskPiiPlaceholders('联系 +86 138-0013-8000')).toBe('联系 [手机]');
    expect(maskPiiPlaceholders('联系 +8613800138000')).toBe('联系 [手机]');
    expect(maskPiiPlaceholders('电话 138 0013 8000')).toBe('电话 [手机]');
  });

  it('同一段里的第二个手机号也替换', () => {
    expect(maskPiiPlaceholders(`${PHONE} 和 13900139000`)).toBe('[手机] 和 [手机]');
  });

  it('邮箱换成 [邮箱]，没有点的不换', () => {
    expect(maskPiiPlaceholders(`邮箱 ${EMAIL}`)).toBe('邮箱 [邮箱]');
    expect(maskPiiPlaceholders('写给 a@b 即可')).toBe('写给 a@b 即可');
  });

  it('校验位正确的身份证换成 [证件号]，错误的 18 位保留', () => {
    expect(idChecksumOk(ID_OK)).toBe(true);
    expect(idChecksumOk(ID_BAD)).toBe(false);
    expect(maskPiiPlaceholders(`证件 ${ID_OK}`)).toBe('证件 [证件号]');
    expect(maskPiiPlaceholders(`批次 ${ID_BAD}`)).toBe(`批次 ${ID_BAD}`);
  });

  it('三类同时出现时都替换，前后文字保留', () => {
    const raw = `虚构提问：联系电话 ${PHONE}，邮箱 ${EMAIL}，证件号 ${ID_OK}。`;
    expect(maskPiiPlaceholders(raw)).toBe(
      '虚构提问：联系电话 [手机]，邮箱 [邮箱]，证件号 [证件号]。',
    );
  });

  it('不改姓名、地址、金额、工号、座机和网址', () => {
    const raw =
      '张伟 上海市浦东新区博云路 2 号 ¥1,200,000 E2019031512 010-12345678 https://github.com/zhangwei-dev/tools';
    expect(maskPiiPlaceholders(raw)).toBe(raw);
  });

  it('夹在字母或更长数字里的号码不替换', () => {
    expect(maskPiiPlaceholders(`x${PHONE}`)).toBe(`x${PHONE}`);
    expect(maskPiiPlaceholders(`${PHONE}a`)).toBe(`${PHONE}a`);
    expect(maskPiiPlaceholders(`订单 ${PHONE}1`)).toBe(`订单 ${PHONE}1`);
  });

  it('空串和已是占位符的文本保持不变', () => {
    expect(maskPiiPlaceholders('')).toBe('');
    expect(maskPiiPlaceholders('已去掉 [手机] [邮箱] [证件号]')).toBe(
      '已去掉 [手机] [邮箱] [证件号]',
    );
  });

  it('不做 NFKC，全角数字和带空格的身份证留给 residual', () => {
    const wide = '联系：１３８-００１３-８０００';
    const spaced = '310115 199506121234';
    expect(maskPiiPlaceholders(wide)).toBe(wide);
    expect(maskPiiPlaceholders(spaced)).toBe(spaced);
    expect(residual(wide)).toBeGreaterThan(0);
    expect(residual(spaced)).toBeGreaterThan(0);
  });
});

describe('maskPiiCounted 只记现有三条规则的替换次数', () => {
  const raw = `虚构提问：联系电话 ${PHONE}，邮箱 ${EMAIL}，证件号 ${ID_OK}。`;

  it('三次替换的文本与 maskPiiPlaceholders 相同，次数为 3', () => {
    const hit = maskPiiCounted(raw);
    expect(hit.count).toBe(3);
    expect(hit.text).toBe(maskPiiPlaceholders(raw));
    expect(hit.text).toBe('虚构提问：联系电话 [手机]，邮箱 [邮箱]，证件号 [证件号]。');
  });

  it('没有三类号码时次数为 0，原文不变', () => {
    const plain = '虚构岗位：负责离线数仓与指标口径。';
    expect(maskPiiCounted(plain)).toEqual({ text: plain, count: 0 });
    expect(maskPiiCounted('')).toEqual({ text: '', count: 0 });
    expect(maskPiiCounted('已去掉 [手机] [邮箱] [证件号]').count).toBe(0);
  });

  it('两个手机号记 2，校验失败的身份证记 0', () => {
    expect(maskPiiCounted(`${PHONE} 和 13900139000`).count).toBe(2);
    expect(maskPiiCounted(`批次 ${ID_BAD}`)).toEqual({ text: `批次 ${ID_BAD}`, count: 0 });
  });

  it('全角数字和带空格的身份证不计入次数', () => {
    const wide = '联系：１３８-００１３-８０００';
    const spaced = '310115 199506121234';
    expect(maskPiiCounted(wide)).toEqual({ text: wide, count: 0 });
    expect(maskPiiCounted(spaced)).toEqual({ text: spaced, count: 0 });
  });

  it('可选 tally 累加次数，不改变占位结果', () => {
    const tally = { count: 0 };
    expect(maskPiiPlaceholders(raw, tally)).toBe(maskPiiPlaceholders(raw));
    expect(maskPiiPlaceholders(`电话 ${PHONE}`, tally)).toBe('电话 [手机]');
    expect(tally.count).toBe(4);
    const again = maskPiiCounted(maskPiiCounted(raw).text);
    expect(again.count).toBe(0);
  });
});
