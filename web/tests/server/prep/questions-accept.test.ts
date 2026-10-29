/** acceptQuestions 全部分支：去重、上限截断、非法项丢弃、顺序保持、空输入、与已存题合并。 */
import { describe, expect, it } from 'vitest';
import { acceptQuestions, type StoredQuestion } from '@/server/prep/questions-accept';

const CATS = [
  'self_awareness',
  'project',
  'technical',
  'behavioral',
  'learning',
  'pressure',
] as const;

const RESUME = '三年Hive数仓经验负责指标口径';
const ENTRY_A = '项目里用Spark做离线计算日批稳定';
const ENTRY_B = '负责指标口径对齐与数据质量巡检';
const ID_A = '11111111-1111-4111-8111-111111111111';
const ID_B = '22222222-2222-4222-8222-222222222222';
const ID_C = '33333333-3333-4333-8333-333333333333';

type Raw = Record<string, unknown>;

function questions(count: number, edit?: (question: Raw, index: number) => void): Raw[] {
  return Array.from({ length: count }, (_, index) => {
    const category = CATS[index % CATS.length];
    const question: Raw = {
      category,
      stem: `${category} 题干 ${index} 请结合岗位`,
      skill: 'Hive',
      basis: 'jd',
      entry_ids: [],
      quote: '',
      points: ['考察口径是否清楚'],
    };
    edit?.(question, index);
    return question;
  });
}

function body(count: number, edit?: (question: Raw, index: number) => void): string {
  return JSON.stringify({ questions: questions(count, edit) });
}

function run(
  content: string,
  resume: { text: string } | null = null,
  entries: Map<string, string> = new Map(),
  generic = false,
) {
  return acceptQuestions(content, resume, entries, generic);
}

function reject(content: string) {
  expect(() => run(content)).toThrow(Error);
}

function keysOf(question: StoredQuestion): string[] {
  return Object.keys(question).sort();
}

describe('acceptQuestions', () => {
  it('空输入：空白、空对象、空数组、坏 JSON 和空围栏都整组失败', () => {
    for (const content of [
      '',
      '   \n',
      'null',
      '[]',
      '1',
      'false',
      '"questions"',
      '{}',
      '{"questions":null}',
      '{"questions":{}}',
      '{"questions":[]}',
      '{"questions":[null]}',
      'not json',
      '```json\n```',
      '```json\n{]\n```',
      '说明\n' + body(12),
    ]) {
      reject(content);
    }
  });

  it('空输入：围栏里的 JSON 和裸 JSON 都能读，前后空白去掉', () => {
    const raw = body(10);
    const fenced = run('```json\n' + raw + '\n```');
    const plainFence = run('```\n' + raw + '\n```');
    const padded = run('\n\n' + raw + '\n');
    expect(fenced.questions).toHaveLength(10);
    expect(plainFence.questions).toHaveLength(10);
    expect(padded.questions).toHaveLength(10);
    expect(fenced.dropped).toBe(0);
    expect(fenced.kept).toBe(0);
  });

  it('非法项丢弃：字段不齐整组失败，不留下半套题', () => {
    const cases: Array<(question: Raw) => void> = [
      (question) => {
        question.category = 1;
      },
      (question) => {
        question.category = 'other';
      },
      (question) => {
        question.basis = 'self';
      },
      (question) => {
        question.basis = 1;
      },
      (question) => {
        question.stem = '   ';
      },
      (question) => {
        question.stem = 12;
      },
      (question) => {
        question.stem = '题'.repeat(501);
      },
      (question) => {
        question.skill = '';
      },
      (question) => {
        question.skill = null;
      },
      (question) => {
        question.skill = '技'.repeat(81);
      },
      (question) => {
        question.points = '考察口径';
      },
      (question) => {
        question.points = ['  ', 1, null];
      },
      (question) => {
        delete question.stem;
      },
    ];
    for (const edit of cases) {
      reject(
        body(12, (question, index) => {
          if (index === 0) edit(question);
        }),
      );
    }
    reject(JSON.stringify({ questions: ['bad', ...questions(11)] }));
    reject(JSON.stringify({ questions: [[], ...questions(11)] }));
  });

  it('非法项丢弃：空要点和非字符串要点丢掉，题还在；非字符串 entry_id 丢掉', () => {
    const accepted = run(
      body(12, (question, index) => {
        if (index === 0) {
          question.points = ['  先写定义  ', '', '  ', 2, null, '再举例'];
          question.entry_ids = [ID_A, 1, null];
          question.quote = 8;
        }
        if (index === 1) question.entry_ids = 'not-an-array';
      }),
    );
    expect(accepted.questions[0]).toMatchObject({
      points: ['先写定义', '再举例'],
      entry_ids: [],
      basis: 'jd',
    });
    expect(accepted.questions[1]?.entry_ids).toEqual([]);
    expect(keysOf(accepted.questions[0]!)).toEqual([
      'basis',
      'category',
      'entry_ids',
      'id',
      'points',
      'skill',
      'status',
      'stem',
    ]);
  });

  it('上限截断：要点超过 8 条只留前 8 条；题干 500 和技能 80 刚好通过', () => {
    const points = ['一', '二', '三', '四', '五', '六', '七', '八', '九'];
    const accepted = run(
      body(12, (question, index) => {
        if (index === 0) question.points = points;
        if (index === 1) question.stem = ` ${'题'.repeat(500)} `;
        if (index === 2) question.skill = '技'.repeat(80);
      }),
    );
    expect(accepted.questions[0]?.points).toEqual(points.slice(0, 8));
    expect(accepted.questions[1]?.stem).toBe('题'.repeat(500));
    expect(accepted.questions[2]?.skill).toBe('技'.repeat(80));
  });

  it('上限截断：少于 10 题、多于 20 题、或六类缺一类，整组失败，不截成 10 到 20', () => {
    reject(body(9));
    reject(body(21));
    reject(
      body(12, (question) => {
        question.category = 'project';
      }),
    );
    expect(run(body(10)).questions).toHaveLength(10);
    expect(run(body(20)).questions).toHaveLength(20);
  });

  it('去重：对不上来源的 entry_id 丢掉，对得上的重复 id 按原顺序留下', () => {
    const entries = new Map<string, string>([
      [ID_A, ENTRY_A],
      [ID_B, `说明\n${ENTRY_B}`],
      [ID_C, ''],
    ]);
    const accepted = run(
      body(12, (question, index) => {
        if (index !== 2) return;
        question.basis = 'entry';
        question.quote = '负责指标口径对齐';
        question.entry_ids = [ID_A, ID_B, ID_B, ID_C, '', 4, ID_B];
      }),
      { text: RESUME },
      entries,
    );
    expect(accepted.questions[2]).toMatchObject({
      basis: 'entry',
      entry_ids: [ID_B, ID_B, ID_B],
    });
    expect(accepted.dropped).toBe(0);
    expect(accepted.kept).toBe(1);
  });

  it('顺序保持：题干、要点和留下的 entry_id 都跟输入顺序一致', () => {
    const entries = new Map<string, string>([
      [ID_A, ENTRY_A],
      [ID_B, ENTRY_B],
    ]);
    const stems = questions(12).map((question) => question.stem);
    const accepted = run(
      body(12, (question, index) => {
        if (index !== 4) return;
        question.basis = 'entry';
        question.quote = ENTRY_A;
        question.entry_ids = [ID_B, ID_A, ID_B];
        question.points = ['  后写例子  ', '先写定义', '再收束'];
      }),
      { text: RESUME },
      entries,
    );
    expect(accepted.questions.map((question) => question.stem)).toEqual(stems);
    expect(accepted.questions[4]?.points).toEqual(['后写例子', '先写定义', '再收束']);
    expect(accepted.questions[4]?.entry_ids).toEqual([ID_A]);
    expect(accepted.questions.map((question) => question.category)).toEqual(
      questions(12).map((question) => question.category),
    );
  });

  it('与已存题合并规则：不读已存题，每次都是完整新列表，状态回到未练习', () => {
    const stored = [{ id: 'stored-1', status: 'mastered', stem: '旧题干请不要并进来' }];
    const content = body(12, (question, index) => {
      if (index === 0) question.stem = stored[0]!.stem;
    });
    const first = run(content);
    const second = run(content);
    expect(first.questions).toHaveLength(12);
    expect(second.questions).toHaveLength(12);
    const ids = [...first.questions, ...second.questions].map((question) => question.id);
    expect(new Set(ids).size).toBe(24);
    expect(ids).not.toContain(stored[0]!.id);
    for (const question of second.questions) {
      expect(question.status).toBe('unpracticed');
      expect(question.id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
      );
    }
    expect(JSON.stringify(second)).not.toContain('quote');
  });

  it('basis：通用题全部改成 jd；quote 对不上或没有简历也改成 jd', () => {
    const quote = '三年*Hive*数仓经验负责';
    const content = body(12, (question, index) => {
      if (index === 0) {
        question.basis = 'resume';
        question.quote = quote;
        question.entry_ids = [ID_A];
      }
      if (index === 1) {
        question.basis = 'entry';
        question.quote = ENTRY_A;
        question.entry_ids = [ID_A];
      }
      if (index === 2) {
        question.basis = 'jd';
        question.entry_ids = [ID_A];
      }
    });
    const generic = run(content, { text: RESUME }, new Map([[ID_A, ENTRY_A]]), true);
    expect(generic.questions.every((question) => question.basis === 'jd')).toBe(true);
    expect(generic.questions.every((question) => question.entry_ids.length === 0)).toBe(true);
    expect(generic.dropped).toBe(2);
    expect(generic.kept).toBe(0);

    const matched = run(content, { text: RESUME }, new Map([[ID_A, ENTRY_A]]));
    expect(matched.questions[0]).toMatchObject({ basis: 'resume', entry_ids: [] });
    expect(matched.questions[1]).toMatchObject({ basis: 'entry', entry_ids: [ID_A] });
    expect(matched.questions[2]).toMatchObject({ basis: 'jd', entry_ids: [] });
    expect(matched.dropped).toBe(0);
    expect(matched.kept).toBe(2);

    const noResume = run(content, null, new Map([[ID_A, ENTRY_A]]));
    expect(noResume.questions[0]).toMatchObject({ basis: 'jd', entry_ids: [] });
    expect(noResume.dropped).toBe(1);
    expect(noResume.kept).toBe(1);
  });

  it('basis：引用过长、过短、对不上原文，或条目一个都对不上，改标 jd', () => {
    const longQuote = '口'.repeat(121);
    const edgeQuote = '口'.repeat(120);
    const entries = new Map<string, string>([
      [ID_A, ENTRY_A],
      [ID_B, edgeQuote],
    ]);
    const accepted = run(
      body(12, (question, index) => {
        if (index === 0) {
          question.basis = 'resume';
          question.quote = '这段引用不在简历里超过六个字';
        }
        if (index === 1) {
          question.basis = 'resume';
          question.quote = 'Hive';
        }
        if (index === 2) {
          question.basis = 'resume';
          question.quote = longQuote;
        }
        if (index === 3) {
          question.basis = 'resume';
          question.quote = edgeQuote;
        }
        if (index === 4) {
          question.basis = 'entry';
          question.quote = ENTRY_B;
          question.entry_ids = [ID_A, 'missing'];
        }
        if (index === 5) {
          question.basis = 'entry';
          question.entry_ids = [];
        }
      }),
      { text: `${RESUME}${edgeQuote}` },
      entries,
    );
    expect(accepted.questions.slice(0, 3).every((question) => question.basis === 'jd')).toBe(true);
    expect(accepted.questions[3]).toMatchObject({ basis: 'resume', entry_ids: [] });
    expect(accepted.questions[4]).toMatchObject({ basis: 'jd', entry_ids: [] });
    expect(accepted.questions[5]).toMatchObject({ basis: 'jd', entry_ids: [] });
    expect(accepted.dropped).toBe(5);
    expect(accepted.kept).toBe(1);
  });
});
