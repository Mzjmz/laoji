import { describe, expect, it } from 'vitest';
import { fitText } from '@/server/ppt/render';
import { PPT_TEMPLATES } from '@/server/ppt/templates';

// 折行按码点，行高 = 字号 × 1.2。不溢出保持原字号；溢出只降到模板下限一档；
// 下限仍放不下则按码点截断要点，并在末尾加「…」。不切开代理对。
const skin = PPT_TEMPLATES[0];

function loneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const cu = text.charCodeAt(i);
    if (cu >= 0xd800 && cu <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i += 1;
    } else if (cu >= 0xdc00 && cu <= 0xdfff) {
      return true;
    }
  }
  return false;
}

const rows = [
  {
    name: 'fit 不溢出时要点与字号保持不变',
    text: '先写计划\n再堵住干扰',
    width: 200,
    height: 80,
    font: skin.body,
    min: skin.bodyMin,
    out: '先写计划\n再堵住干扰',
    size: skin.body,
  },
  {
    name: 'fit 行高刚好放下时不缩字',
    text: '好',
    width: 200,
    height: skin.body * 1.2,
    font: skin.body,
    min: skin.bodyMin,
    out: '好',
    size: skin.body,
  },
  {
    name: 'shrink 换行溢出时缩到正文字号下限，原文不变',
    text: '先写计划再堵',
    width: 72,
    height: 40,
    font: skin.body,
    min: skin.bodyMin,
    out: '先写计划再堵',
    size: skin.bodyMin,
  },
  {
    name: 'shrink 标题溢出时缩到标题字号下限，不低于下限',
    text: '深度工作法',
    width: 120,
    height: 40,
    font: skin.title,
    min: skin.titleMin,
    out: '深度工作法',
    size: skin.titleMin,
  },
  {
    name: 'min-truncate 下限仍溢出则截断要点并以…结尾',
    text: '甲乙丙丁\n戊己庚辛癸',
    width: 56,
    height: 40,
    font: skin.body,
    min: skin.bodyMin,
    out: '甲乙丙丁\n戊己庚…',
    size: skin.bodyMin,
  },
  {
    name: 'min-truncate 已在下限时不再缩小，截断并以…结尾',
    text: '甲乙丙',
    width: 28,
    height: 20,
    font: skin.bodyMin,
    min: skin.bodyMin,
    out: '甲…',
    size: skin.bodyMin,
  },
  {
    name: 'emoji 截断落在 emoji 上时保留整颗，不留半个代理项',
    text: '😀甲乙',
    width: 28,
    height: 20,
    font: skin.body,
    min: skin.bodyMin,
    out: '😀…',
    size: skin.bodyMin,
  },
  {
    name: 'emoji 汉字与 emoji 混合时按码点截断',
    text: '甲😀乙丙',
    width: 42,
    height: 20,
    font: skin.body,
    min: skin.bodyMin,
    out: '甲😀…',
    size: skin.bodyMin,
  },
  {
    name: 'empty 空串保持空串和原字号',
    text: '',
    width: 200,
    height: 80,
    font: skin.body,
    min: skin.bodyMin,
    out: '',
    size: skin.body,
  },
];

describe('AC-12-10 fitText', () => {
  it('AC-12-10: 三套模板共用标题与正文字号下限', () => {
    expect(skin).toBeDefined();
    expect(skin.title).toBe(28);
    expect(skin.titleMin).toBe(20);
    expect(skin.body).toBe(18);
    expect(skin.bodyMin).toBe(14);
    expect(skin.titleMin).toBeLessThan(skin.title);
    expect(skin.bodyMin).toBeLessThan(skin.body);
    for (const item of PPT_TEMPLATES) {
      expect(item.title).toBe(skin.title);
      expect(item.titleMin).toBe(skin.titleMin);
      expect(item.body).toBe(skin.body);
      expect(item.bodyMin).toBe(skin.bodyMin);
    }
  });

  it.each(rows)('AC-12-10: $name', (row) => {
    const got = fitText(row.text, row.width, row.height, row.font, row.min);
    expect(got).toEqual({ text: row.out, font: row.size });
    expect(got.font === row.font || got.font === row.min).toBe(true);
    expect(got.font).toBeGreaterThanOrEqual(row.min);
    expect(loneSurrogate(got.text)).toBe(false);
    if (got.text.endsWith('…') && got.text !== row.text) {
      const kept = [...got.text].slice(0, -1).join('');
      expect([...row.text].slice(0, [...kept].length).join('')).toBe(kept);
      expect(got.font).toBe(row.min);
      expect([...got.text].at(-1)).toBe('…');
    }
  });
});
