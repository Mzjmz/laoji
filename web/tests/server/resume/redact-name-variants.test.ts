import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { redact } from '@/server/resume/redact';

const FX = path.resolve(__dirname, '../../fixtures/resume');
const sample = fs.readFileSync(path.join(FX, 'resume-redact-sample.md'), 'utf8');
const expected = fs.readFileSync(path.join(FX, 'resume-redact-expected.md'), 'utf8');

/** 与简历脱敏夹具同一份文本。这些词和姓名共字，正文里必须原样留下。 */
const SHARED = [
  '张磊、张晓梅',
  '《张江 3 号线数据接入规范》',
  'https://github.com/zhangwei-dev/flink-cdc-tools',
] as const;

const experience = sample.slice(sample.indexOf('## 工作经历'));

function expectShared(text: string) {
  for (const s of SHARED) expect(text).toContain(s);
}

describe('AC-09-35 姓名变体规则 f', () => {
  it('AC-09-35 夹具姓名「张伟」无空格版替换为 [姓名]，共字词不替换', () => {
    const r = redact(sample);
    expect(r.fullName).toBe('张伟');
    expect(r.text).toBe(expected);
    expectShared(r.text);
    expect(r.text).not.toContain('张伟');
  });

  it('AC-09-35 姓名「张伟」时正文「张 伟」替换为 [姓名]，「张伟明」「张」「Wei」不替换', () => {
    const src = sample.replace(
      '三年实时数仓经验，熟悉数据治理。张伟，期待与您交流。',
      '三年实时数仓经验，熟悉数据治理。张 伟负责，张伟明协助。单字张。单独 Wei。',
    );
    const r = redact(src);
    expect(r.fullName).toBe('张伟');
    expect(r.text).toContain('[姓名]负责，张伟明协助。单字张。单独 Wei。');
    expect(r.text).not.toContain('张 伟');
    expectShared(r.text);
  });

  it('AC-09-35 标签「赵 安然」带空格原样与去空格版都替换为 [姓名]，夹具共字词不替换', () => {
    const src = [
      '## 个人信息',
      '姓名：赵 安然',
      '基本信息里写赵安然。',
      experience,
      '经历里也写赵安然。',
      '经历里也写赵 安然。',
    ].join('\n');
    const r = redact(src);
    expect(r.fullName).toBe('赵安然');
    expect(r.text).toContain('姓名：[姓名]');
    expect(r.text).toContain('基本信息里写[姓名]。');
    expect(r.text).toContain('经历里也写[姓名]。');
    expect(r.text).not.toContain('赵安然');
    expect(r.text).not.toContain('赵 安然');
    expect(r.text).toContain('张伟为主要维护者');
    expect(r.text).toContain('张伟，期待与您交流。');
    expectShared(r.text);
  });

  it('AC-09-35 姓名行括号内拼音和英文名替换为 [姓名]，zhangwei-dev 与张伟明不替换', () => {
    const src =
      sample.replace('姓名：张伟', '姓名：张伟（Zhang Wei）') +
      '\nZhang Wei 提交，ZhangWei 也提交，Wei Zhang 在列。同事张伟明。单字张。单独 Wei。';
    const r = redact(src);
    expect(r.fullName).toBe('张伟');
    const body = r.text.split('\n').at(-1) ?? '';
    expect(body).toBe(
      '[姓名] 提交，[姓名] 也提交，[姓名] 在列。同事张伟明。单字张。单独 Wei。',
    );
    expect(r.text).not.toContain('Zhang Wei');
    expect(r.text).not.toContain('ZhangWei');
    expect(r.text).not.toContain('Wei Zhang');
    expectShared(r.text);
  });

  it('AC-09-35 首行 Latin Name (中文名) 两个名字都替换为 [姓名]，夹具共字词不替换', () => {
    const src = `Zhang Wei (张伟)\n手机：13800138000\n${experience}\nZhang Wei 与张伟与 ZhangWei 与 Wei Zhang。`;
    const r = redact(src);
    expect(r.fullName).toBe('张伟');
    expect(r.text.startsWith('[姓名] ([姓名])')).toBe(true);
    expect(r.text).toContain('[姓名] 与[姓名]与 [姓名] 与 [姓名]。');
    expect(r.text).toContain('[手机]');
    expect(r.text).not.toContain('Zhang Wei');
    expect(r.text).not.toContain('ZhangWei');
    expect(r.text).not.toContain('Wei Zhang');
    expect(r.text).not.toContain('13800138000');
    expect(r.text).toContain('[姓名]为主要维护者');
    expectShared(r.text);
  });

  it('AC-09-35 无标签夹具首行「张伟」替换为 [姓名]，「张伟明」「张」「Wei」不替换', () => {
    const src = sample.replace('- 姓名：张伟 | ', '- ') + '\n张伟明协助。单字张。单独 Wei。';
    const r = redact(src);
    expect(r.fullName).toBe('张伟');
    expect(r.text.startsWith('# [姓名]')).toBe(true);
    expect(r.text).toContain('张伟明协助。单字张。单独 Wei。');
    expect(r.text).toContain('[姓名]为主要维护者');
    expectShared(r.text);
  });

  it('AC-09-35 三字姓名「欧阳娜」的带空格版与去空格版替换为 [姓名]，「欧阳娜明」不替换', () => {
    const src = ['## 个人信息', '姓名：欧阳娜', '## 工作经历', '欧 阳娜负责。欧阳娜明协助。欧阳娜。'].join(
      '\n',
    );
    const r = redact(src);
    expect(r.fullName).toBe('欧阳娜');
    expect(r.text).toContain('[姓名]负责。欧阳娜明协助。[姓名]。');
    expect(r.text).not.toContain('欧 阳娜');
    expect(r.text).not.toContain('欧阳娜。');
  });

  it('AC-09-35 带空格姓名「张 伟」不把「张 伟明」拆开', () => {
    const src = ['## 个人信息', '姓名：张 伟', '## 工作经历', '张 伟负责。张 伟明协助。张伟明也在。'].join(
      '\n',
    );
    const r = redact(src);
    expect(r.fullName).toBe('张伟');
    expect(r.text).toContain('[姓名]负责。张 伟明协助。张伟明也在。');
    expect(r.text).not.toContain('[姓名]明');
  });

  it('AC-09-35 反例：前 10 行只有「个人简历」「产品经理」时不替换，fullName 为空', () => {
    const src = ['个人简历', '产品经理', '手机：13800138000', '## 工作经历', '负责增长。产品经理岗位。'].join(
      '\n',
    );
    const r = redact(src);
    expect(r.fullName).toBeNull();
    expect(r.text).toContain('个人简历');
    expect(r.text).toContain('产品经理');
    expect(r.text).toContain('产品经理岗位。');
    expect(r.text).not.toContain('[姓名]');
    expect(r.text).toContain('[手机]');
    expect(r.text).not.toContain('13800138000');
  });
});
