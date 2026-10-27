import { describe, expect, it } from 'vitest';
import {
  normalizePrepWeights,
  scorePrepMatch,
  type EvidenceType,
  type PrepScoreInput,
  type SkillLevel,
} from '@/server/prep/score';

/**
 * AC-09-19 / AC-09-22 / AC-09-5a。表驱动，输入是已校验的档位和证据类型。
 * score = round(Σ 归一权重 × 档位分 × 最高系数)。先加总再 round。
 * out：score basis confidence notice high muted levels [weights] [coeffs] [evidenced] [covered]。null 是空值，- 表示不核对该列。
 */
type Flags = 'R' | 'S' | 'RS' | '-';
type Row = [ac: string, title: string, flags: Flags, spec: string, out: string];

const LEVELS = new Set<SkillLevel>(['mastered', 'partial', 'gap']);
const TYPES = new Set<EvidenceType>(['resume', 'entry', 'self']);

function parse(flags: Flags, spec: string): PrepScoreInput {
  const rows = spec.split('|').map((part) => {
    const [name, weight, level, types = ''] = part.split(':');
    if (!name || !weight || !level || !LEVELS.has(level as SkillLevel))
      throw new Error(`bad spec: ${part}`);
    const evidence = types
      ? types.split(',').map((type) => {
          if (!TYPES.has(type as EvidenceType)) throw new Error(`bad type: ${type}`);
          return { type: type as EvidenceType, ref_id: type, quote: `${name.trim()}的有效证据` };
        })
      : [];
    return { name, weight: Number(weight), level: level as SkillLevel, evidence };
  });
  return {
    hasResume: flags === 'R' || flags === 'RS',
    hasSelf: flags === 'S' || flags === 'RS',
    weights: rows.map((row) => ({
      name: row.name,
      kind: row.name.trim() === '沟通' ? 'soft' : 'hard',
      weight: row.weight,
    })),
    skills: rows.map((row) => ({ name: row.name, level: row.level, evidence: row.evidence })),
  };
}

/** name:weight:level:type,type。权重是归一前的整数。空类型表示没有有效证据。 */
const cases: Row[] = [
  [
    'AC-09-19',
    '固定档位与权重算出 §4.6 整数分，仅条目证据最高部分',
    'RS',
    'Java:40:mastered:resume|React:30:partial:resume|沟通:30:partial:self',
    '67 resume normal null 0 0 mastered,partial,partial 40,30,30 1,1,0.8 3 100',
  ],
  [
    'AC-09-19 AC-09-5a',
    '只有条目证据时已掌握降为部分，无简历出分且仅供参考',
    '-',
    '队列:100:mastered:entry',
    '30 kb low prep.match_no_resume 0 0 partial - 0.6 1 100',
  ],
  [
    'AC-09-19',
    '已掌握但没有有效证据时按缺口计，分为 0',
    'R',
    '算法:100:mastered:',
    '0 resume low prep.match_low_conf 0 1 gap - - 0 0',
  ],
  [
    'AC-09-19',
    '同一技能取最高证据系数，有简历证据时不封顶部分',
    'RS',
    '工程:100:mastered:entry,self,resume',
    '100 resume low prep.match_low_conf 0 1 mastered - 1 1 100',
  ],
  [
    'AC-09-19',
    '权重合计不是 100 时归一，条目封顶后 82.5 进位为 83',
    'R',
    '甲:3:mastered:resume|乙:1:mastered:entry',
    '83 resume low prep.match_low_conf 0 1 mastered,partial 75,25 1,0.6 2 100',
  ],
  [
    'AC-09-19',
    '先对总和 round，两个 4.5 得到 9 而不是 10',
    'R',
    '甲:15:partial:entry|乙:15:partial:entry|丙:70:gap:',
    '9 resume low prep.match_low_conf 0 1 partial,partial,gap - - 2 30',
  ],
  [
    'AC-09-22',
    'basis=resume 分数 80 且证据充足时 J7',
    'R',
    '甲:40:mastered:resume|乙:20:mastered:resume|丙:40:partial:resume',
    '80 resume normal prep.match_high 1 0 mastered,mastered,partial - - 3 100',
  ],
  [
    'AC-09-22',
    '分数 79 且证据充足时不出 J7，也不是低置信度',
    'RS',
    '甲:40:mastered:resume|乙:30:mastered:self|丙:30:partial:resume',
    '79 resume normal null 0 0 mastered,mastered,partial - 1,0.8,1 3 100',
  ],
  [
    'AC-09-22',
    '分数 80 但有效证据技能只有 2 个时低置信度且不出 J7',
    'R',
    '甲:50:mastered:resume|乙:30:mastered:resume|丙:20:gap:',
    '80 resume low prep.match_low_conf 0 1 mastered,mastered,gap - - 2 80',
  ],
  [
    'AC-09-22',
    '有效证据技能 3 个但权重覆盖 49 时低置信度',
    'R',
    '甲:16:mastered:resume|乙:16:mastered:resume|丙:17:mastered:resume|丁:51:gap:',
    '49 resume low prep.match_low_conf 0 1 mastered,mastered,mastered,gap - - 3 49',
  ],
  [
    'AC-09-22',
    '权重覆盖正好 50 且技能不少于 3 个时不是低置信度',
    'R',
    '甲:20:mastered:resume|乙:15:mastered:resume|丙:15:mastered:resume|丁:50:gap:',
    '50 resume normal null 0 0 mastered,mastered,mastered,gap - - 3 50',
  ],
  [
    'AC-09-5a',
    '只有自述时出分，只标未上传简历，不标低置信度',
    'S',
    '经历:100:partial:self',
    '40 self low prep.match_no_resume 0 0 partial - 0.8 1 100',
  ],
  [
    'AC-09-5a',
    '知识库命中与自述并存时 basis 取 kb，80 分仍只供参考且不出 J7',
    'S',
    '项目:100:mastered:entry,self',
    '80 kb low prep.match_no_resume 0 0 mastered - 0.8 1 100',
  ],
  [
    'AC-09-5a',
    '无简历无自述无条目证据时不出分，只给匹配引导',
    '-',
    '岗位:40:mastered:resume,self',
    'null none null prep.match_guide 0 0 gap - - 0 0',
  ],
];

function summary(flags: Flags, spec: string): string {
  const got = scorePrepMatch(parse(flags, spec));
  const cell = (value: string | number | null | undefined) =>
    value === null || value === undefined || value === '' ? 'null' : String(value);
  return [
    cell(got.score),
    got.basis,
    cell(got.confidence),
    cell(got.notice),
    got.high ? '1' : '0',
    got.scoreMuted ? '1' : '0',
    got.skills.map((s) => s.level).join(','),
    got.skills.map((s) => s.weight).join(','),
    got.skills.map((s) => s.coefficient).join(','),
    String(got.evidencedSkillCount),
    String(got.coveredWeight),
  ].join(' ');
}

describe('§4.6 匹配度计分', () => {
  it.each(cases)('%s %s', (ac, title, flags, spec, out) => {
    const got = scorePrepMatch(parse(flags, spec));
    const actual = summary(flags, spec).split(' ');
    out.split(' ').forEach((part, index) => {
      if (part !== '-') expect(actual[index], `${ac} ${title}`).toBe(part);
    });
    if (got.score !== null)
      expect(Number.isInteger(got.score) && got.score >= 0 && got.score <= 100).toBe(true);
    expect([0, 100]).toContain(got.skills.reduce((sum, skill) => sum + skill.weight, 0));
    if (got.basis !== 'resume') {
      expect(got.notice === 'prep.match_low_conf' || got.high || got.scoreMuted).toBe(false);
    }
    if (got.basis === 'none') expect(got.notice).toBe('prep.match_guide');
    if (got.basis === 'kb' || got.basis === 'self') expect(got.notice).toBe('prep.match_no_resume');
    expect(scorePrepMatch(parse(flags, spec))).toEqual(got);
  });

  it('AC-09-19 权重归一：2+2 为 50/50，1+1+1 为 34/33/33，非正数记 0', () => {
    expect(normalizePrepWeights([2, 2])).toEqual([50, 50]);
    expect(normalizePrepWeights([1, 1, 1])).toEqual([34, 33, 33]);
    expect(normalizePrepWeights([0, 0])).toEqual([0, 0]);
    expect(normalizePrepWeights([-3, 2.4])).toEqual([0, 100]);
    expect(normalizePrepWeights([80, 40])).toEqual([67, 33]);
  });

  it('AC-09-19 权重表以外的技能不改变分数，名称去掉首尾空白后对齐', () => {
    const input = parse(
      'RS',
      ' Java :40:mastered:resume|React:30:partial:resume|沟通:30:partial:self',
    );
    input.skills = [
      ...(input.skills ?? []),
      {
        name: '无关',
        level: 'mastered',
        evidence: [{ type: 'entry', ref_id: 'e', quote: '笔记里的消息队列' }],
      },
    ];
    const got = scorePrepMatch(input);
    expect(got.score).toBe(67);
    expect(got.skills.map((s) => s.name)).toEqual(['Java', 'React', '沟通']);
    expect(got.strengths).toEqual(['Java']);
    expect(got.improvements).toEqual(['React', '沟通']);
    expect(got.gapCount).toBe(0);
  });
});
