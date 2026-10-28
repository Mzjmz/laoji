import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { idChecksumOk, redact } from '@/server/resume/redact';

/** 与 redact.ts 一致：全文（含换行）前 ceil(15%) 个字符末字符所在的 1-based 行号。 */
function specL15(text: string): number {
  const lines = text.split('\n');
  const total = text.length;
  if (total === 0) return 1;
  const need = Math.ceil(total * 0.15);
  let seen = 0;
  for (let i = 0; i < lines.length; i++) {
    seen += lines[i].length;
    if (seen >= need) return i + 1;
    if (i < lines.length - 1) {
      seen += 1;
      if (seen >= need) return i + 1;
    }
  }
  return lines.length;
}

const ID = '330106199203184219';
const BATCH = '310115199506121230';
const HEAD = [
  '林晓舟',
  '手机：13900001111',
  '邮箱：lin.xiaozhou@example.com',
  `身份证号：${ID}`,
  '现居地址：上海市浦东新区张江路 1000 弄 8 号 502 室',
  '出生年月：1992-03-18',
  '微信：wx_short_7',
  '民族：汉族',
  '籍贯：江苏南通',
  '微信：wx_short_10',
];

function newlineIndex(text: string, lineIndex: number): number {
  const lines = text.split('\n');
  let at = 0;
  for (let i = 0; i < lineIndex; i++) at += lines[i].length + 1;
  return at + lines[lineIndex].length;
}

/** 把前 15% 的末字符钉在第 k 行（0-based）的行尾，或钉在该行结束的换行上。 */
function forceBoundary(onNewline: boolean): { text: string; limit: number } {
  const k = 12;
  const width = 36;
  const lines = [...HEAD];
  while (lines.length < k + 4) lines.push('测'.repeat(width));
  const base = newlineIndex(lines.join('\n'), k);
  const targetNeed = onNewline ? base + 1 : base;
  for (let extra = 0; extra < 4000; extra++) {
    const trial = lines.slice();
    trial[trial.length - 1] = '测'.repeat(width + extra);
    const text = trial.join('\n');
    if (Math.ceil(text.length * 0.15) !== targetNeed) continue;
    const arr = text.split('\n');
    const inMark = '微信：wx_edge_in';
    const outMark = '微信：wx_edge_out 电话 13700003333';
    arr[k] = inMark + '测'.repeat(arr[k].length - inMark.length);
    arr[k + 1] = outMark + '测'.repeat(arr[k + 1].length - outMark.length);
    const planted = arr.join('\n');
    return { text: planted, limit: k + 1 };
  }
  throw new Error(`未找到 15% 边界 onNewline=${onNewline}`);
}

describe('AC-09-34 无标题简历', () => {
  it('AC-09-34 短简历前 10 行大于前 15% 字符，第 10 行全字段替换，第 11 行只替换四类', () => {
    expect(idChecksumOk(ID)).toBe(true);
    expect(idChecksumOk(BATCH)).toBe(false);
    const outside =
      '微信：wx_short_11 座机：0571-88880001 同事沈秋白 日期 2019-06-01 电话 13700003333 邮箱 wai.bu@example.com';
    const tail = `林晓舟在青岚数据有限公司继续做数据开发，批次 ${BATCH} 保留。`;
    const text = [...HEAD, outside, tail].join('\n');
    expect(specL15(text)).toBeLessThan(10);

    const out = redact(text).text.split('\n');
    expect(out[0]).toBe('[姓名]');
    expect(out[1]).toBe('手机：[手机]');
    expect(out[2]).toBe('邮箱：[邮箱]');
    expect(out[3]).toBe('身份证号：[证件号]');
    expect(out[4]).toBe('现居地址：上海[详细地址]');
    expect(out[5]).toBe('出生年月：[出生日期]');
    expect(out[6]).toBe('微信：[联系方式]');
    expect(out[7]).toBe('民族：[已移除]');
    expect(out[8]).toBe('籍贯：[已移除]');
    expect(out[9]).toBe('微信：[联系方式]');
    expect(out[10]).toBe(
      '微信：wx_short_11 座机：0571-88880001 同事沈秋白 日期 2019-06-01 电话 [手机] 邮箱 [邮箱]',
    );
    expect(out[11]).toBe(`[姓名]在青岚数据有限公司继续做数据开发，批次 ${BATCH} 保留。`);
    expect(out[10]).not.toContain('13700003333');
    expect(out[10]).not.toContain('wai.bu@example.com');
    expect(out.join('\n')).not.toContain('林晓舟');
    expect(out[10]).toContain('沈秋白');
    expect(out[11]).toContain('青岚数据有限公司');
  });

  it('AC-09-34 长简历前 15% 末字符在行内时，该行全字段替换，下一行只替换四类', () => {
    const { text, limit } = forceBoundary(false);
    expect(specL15(text)).toBe(limit);
    expect(limit).toBeGreaterThan(10);
    const need = Math.ceil(text.length * 0.15);
    expect(text[need - 1]).not.toBe('\n');
    const out = redact(text).text.split('\n');
    expect(out[limit - 1].startsWith('微信：[联系方式]')).toBe(true);
    expect(out[limit]).toContain('微信：wx_edge_out');
    expect(out[limit]).toContain('电话 [手机]');
    expect(out[limit]).not.toContain('13700003333');
    expect(out[limit]).not.toContain('[联系方式]');
  });

  it('AC-09-34 长简历前 15% 末字符是换行时，换行所在行仍算区内', () => {
    const { text, limit } = forceBoundary(true);
    expect(specL15(text)).toBe(limit);
    expect(limit).toBeGreaterThan(10);
    const need = Math.ceil(text.length * 0.15);
    expect(text[need - 1]).toBe('\n');
    const out = redact(text).text.split('\n');
    expect(out[limit - 1].startsWith('微信：[联系方式]')).toBe(true);
    expect(out[limit]).toContain('微信：wx_edge_out');
    expect(out[limit]).toContain('电话 [手机]');
    expect(out[limit]).not.toContain('13700003333');
  });

  it('AC-09-34 fixture 无标题简历按较大者切区，区外正文只替换四类', () => {
    const text = fs.readFileSync(
      path.resolve(__dirname, '../../fixtures/resume/resume-untitled.md'),
      'utf8',
    );
    const src = text.replace(/\r\n/g, '\n').replace(/\n$/, '');
    const limit = Math.max(10, specL15(src));
    expect(specL15(src)).toBeGreaterThan(10);
    const lines = src.split('\n');
    const marker = lines.findIndex((line) => line.includes('wx_fixture_out'));
    expect(marker).toBeGreaterThanOrEqual(limit);
    const kept = lines.findIndex((line) => line.startsWith('日报口径由同事沈秋白'));
    expect(kept).toBeGreaterThanOrEqual(limit);

    const out = redact(src).text.split('\n');
    expect(out[0]).toBe('[姓名]');
    expect(out[1]).toBe('手机：[手机]');
    expect(out[2]).toBe('邮箱：[邮箱]');
    expect(out[3]).toBe('身份证号：[证件号]');
    expect(out[4]).toBe('现居地址：上海[详细地址]');
    expect(out[5]).toBe('出生年月：[出生日期]');
    expect(out[6]).toBe('微信：[联系方式]');
    expect(out[7]).toBe('民族：[已移除]');
    expect(out[8]).toBe('籍贯：[已移除]');
    expect(out[9]).toBe('性别：男');
    expect(out[kept]).toBe(lines[kept]);
    expect(out[marker]).toBe(
      '区外正文保留青岚数据有限公司与同事沈秋白，日期 2019-06-01 不改。微信：wx_fixture_out 座机：0571-88880001 电话 [手机] 邮箱 [邮箱]。批次 310115199506121230 保留。[姓名]。',
    );
    expect(out[marker]).not.toContain('13700006666');
    expect(out[marker]).not.toContain('out.side@example.com');
  });

  it('AC-09-34 有经历区标题时基本信息区不被 10 行截断', () => {
    const lines = ['林晓舟'];
    for (let n = 2; n <= 12; n++) lines.push(`微信：wx_titled_${n}`);
    lines.push('## 工作经历');
    lines.push('微信：wx_after_heading 同事沈秋白在青岚数据有限公司。电话 13700005555');
    const out = redact(lines.join('\n')).text.split('\n');
    expect(out[11]).toBe('微信：[联系方式]');
    expect(out[12]).toBe('## 工作经历');
    expect(out[13]).toBe('微信：wx_after_heading 同事沈秋白在青岚数据有限公司。电话 [手机]');
    expect(out[13]).not.toContain('13700005555');
  });
});
