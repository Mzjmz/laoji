/** 押题 6 类。顺序与 openapi questions.category、服务端 QUESTION_CATEGORIES 一致。 */
export const QUESTION_CATEGORIES = [
  'self_awareness',
  'project',
  'technical',
  'behavioral',
  'learning',
  'pressure',
] as const;

export type QuestionCategory = (typeof QUESTION_CATEGORIES)[number];

export const QUESTION_CATEGORY_LABEL: Record<QuestionCategory, string> = {
  self_awareness: '自我认知',
  project: '项目经历',
  technical: '技术能力',
  behavioral: '行为面试',
  learning: '学习能力',
  pressure: '抗压能力',
};

export const PRACTICE_STATUSES = ['unpracticed', 'viewed', 'mastered'] as const;
export type PracticeStatus = (typeof PRACTICE_STATUSES)[number];

export const PRACTICE_LABEL: Record<PracticeStatus, string> = {
  unpracticed: '未练习',
  viewed: '已看',
  mastered: '已标记掌握',
};

export function isPracticeStatus(value: string): value is PracticeStatus {
  return (PRACTICE_STATUSES as readonly string[]).includes(value);
}

export interface QuestionGroup<T> {
  category: QuestionCategory;
  label: string;
  count: number;
  items: T[];
}

/** 固定六组。不认识的 category 不进组，组内题目原样保留 entry_ids 和练习状态。 */
export function groupQuestions<T extends { category?: string | null }>(
  questions: readonly T[] | null | undefined,
): QuestionGroup<T>[] {
  const list = questions ?? [];
  return QUESTION_CATEGORIES.map((category) => {
    const items = list.filter((item) => item.category === category);
    return { category, label: QUESTION_CATEGORY_LABEL[category], count: items.length, items };
  });
}
