/**
 * 岗位解析三步写回的示例内容。
 * 拆解、匹配、备战清单都在这里生成，id 用正式的字符串。
 */
import type { components } from '@/api/generated/schema';
import { PREP_CATEGORY_ID } from '@/mocks/prep/ids';
import type { PrepChecklistItem } from '@/lib/prep/types';
import { st, type Rec } from './state';

type JobCard = components['schemas']['JobCard'];

export function fillBreakdown(rec: Rec) {
  const skills = [
    { name: 'Hive', kind: 'hard' as const, weight: 30 },
    { name: 'Spark', kind: 'hard' as const, weight: 40 },
    { name: '沟通', kind: 'soft' as const, weight: 30 },
  ];
  const breakdown: NonNullable<JobCard['breakdown']> = {
    summary: '这个岗位要做离线数仓、任务开发和指标口径。',
    skills,
    career_paths: [
      { track: 'tech_expert', desc: '深耕计算引擎与数仓模型' },
      { track: 'biz_expert', desc: '把指标口径和业务对齐' },
      { track: 'general', desc: '数据质量与协作可以迁移到别的团队' },
    ],
  };
  if (rec.config.p1b) {
    breakdown.truth = {
      strengths: ['有离线数仓经验'],
      challenges: ['业务口径变化快'],
      advice: '先把指标定义写清楚再谈优化',
    };
  }
  rec.card.breakdown = breakdown;
}

export function fillMatch(rec: Rec) {
  const c = rec.card;
  const resumeOk =
    !!c.has_resume &&
    c.notice !== 'redact_failed' &&
    c.notice !== 'parse_failed' &&
    c.redact_status !== 'failed';
  if (resumeOk) {
    if (rec.lowConf || st.forceLowConf) {
      c.match = {
        score: 42,
        confidence: 'low',
        basis: 'resume',
        strengths: [],
        improvements: ['有效证据不足'],
        skills: [{ name: 'Hive', level: 'gap', evidence: [] }],
      };
    } else {
      const ref = c.resume_file_id || c.id || '';
      c.match = {
        score: 86,
        confidence: 'normal',
        basis: 'resume',
        strengths: ['Hive 与离线开发'],
        improvements: ['指标治理还可以补笔记'],
        skills: [
          {
            name: 'Hive',
            level: 'mastered',
            evidence: [{ type: 'resume', ref_id: ref, quote: '熟悉 Hive SQL' }],
          },
          {
            name: 'Spark',
            level: 'mastered',
            evidence: [{ type: 'resume', ref_id: ref, quote: 'Spark 离线开发' }],
          },
          {
            name: '指标口径',
            level: 'partial',
            evidence: [{ type: 'resume', ref_id: ref, quote: '指标口径治理' }],
          },
        ],
      };
      if (st.citeEntry) {
        c.match.skills?.push({
          name: '建模',
          level: 'partial',
          evidence: [{ type: 'entry', ref_id: st.citeEntry.id, quote: st.citeEntry.quote }],
        });
      }
    }
  } else if (st.kbHit) {
    c.match = {
      score: 64,
      confidence: 'low',
      basis: 'kb',
      strengths: ['知识库里有数仓笔记'],
      improvements: ['还没有简历对照'],
      skills: [
        {
          name: 'Hive',
          level: 'partial',
          evidence: [
            {
              type: 'entry',
              ref_id: '00000000-0000-4000-8000-0000000000e1',
              quote: '数仓分层笔记',
            },
          ],
        },
      ],
    };
  } else if (c.self_intro && c.self_intro.length >= 6) {
    c.match = {
      score: 58,
      confidence: 'low',
      basis: 'self',
      strengths: ['自述里提到相关经历'],
      improvements: ['没有简历，分数只供参考'],
      skills: [
        {
          name: '自述经历',
          level: 'partial',
          evidence: [{ type: 'self', ref_id: c.id || '', quote: c.self_intro.slice(0, 12) }],
        },
      ],
    };
  } else {
    c.match = {
      score: null,
      confidence: null,
      basis: 'none',
      strengths: [],
      improvements: [],
      skills: [],
    };
  }
  c.match_score = c.match?.score ?? null;
  c.match_basis = c.match?.basis ?? null;
  c.confidence = c.match?.basis === 'resume' ? (c.match?.confidence ?? null) : null;
  if (c.match?.basis === 'kb' || c.match?.basis === 'self') c.confidence = 'low';
}

export function checklistItem(text: string): PrepChecklistItem {
  return {
    id: crypto.randomUUID(),
    text,
    done: false,
    target_category_id: PREP_CATEGORY_ID,
  };
}

/** 浏览器 e2e 点「生成」押题时写入一题。单测不走这条，不改已种下的题目。 */
export function fillQuestions(rec: Rec) {
  if ((rec.card.questions?.length ?? 0) > 0) return;
  rec.card.questions = [
    {
      id: '00000000-0000-4000-8000-0000000000c1',
      category: 'technical',
      stem: '分区表为什么要指定分区字段',
      skill: 'Hive',
      basis: 'jd',
      entry_ids: [],
      points: ['先写清分区字段再举例'],
      status: 'unpracticed',
    },
  ];
  rec.card.generic_questions = false;
}

export function fillPlan(rec: Rec) {
  const checklist = [checklistItem('补一条 Hive 分区笔记'), checklistItem('整理 Spark 调优要点')];
  const plan: NonNullable<Rec['card']['plan']> = {
    checklist,
  };
  if (rec.config.p1d) {
    plan.strategy = [
      {
        title: '用项目讲指标',
        why: '岗位强调口径',
        action: '去补笔记',
        follow_up: '如果口径冲突你怎么处理',
      },
    ];
  }
  rec.card.plan = plan;
}
