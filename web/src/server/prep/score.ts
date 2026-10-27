import 'server-only';

/** §4.6。档位 1/0.5/0、系数 1/0.8/0.6，用 ×2 与 ×10 做整数，score = round(Σ 权重 × 档位 × 系数)。 */
const LEVEL_NUM = { mastered: 2, partial: 1, gap: 0 } as const;
const COEFF_NUM = { resume: 10, self: 8, entry: 6 } as const;
const POINT_DENOM = 20;

export type SkillLevel = keyof typeof LEVEL_NUM;
export type EvidenceType = keyof typeof COEFF_NUM;
export type MatchBasis = 'resume' | 'kb' | 'self' | 'none';
export type MatchConfidence = 'normal' | 'low' | null;
export type MatchNotice =
  'prep.match_high' | 'prep.match_low_conf' | 'prep.match_no_resume' | 'prep.match_guide' | null;

export interface MatchWeight {
  name: string;
  kind: 'hard' | 'soft';
  weight: number;
}
export interface MatchEvidence {
  type: EvidenceType;
  ref_id?: string;
  quote?: string;
}

export interface MatchSkillInput {
  name: string;
  level: SkillLevel;
  evidence?: readonly MatchEvidence[];
}

export interface PrepScoreInput {
  /** 有简历快照则 basis=resume。有自述且无条目证据时 basis=self。 */
  hasResume: boolean;
  hasSelf: boolean;
  weights: readonly MatchWeight[];
  skills?: readonly MatchSkillInput[];
}

export interface ScoredPrepSkill {
  name: string;
  kind: 'hard' | 'soft';
  weight: number;
  level: SkillLevel;
  coefficient: number;
  evidence: MatchEvidence[];
}

export interface PrepScore {
  score: number | null;
  basis: MatchBasis;
  confidence: MatchConfidence;
  notice: MatchNotice;
  high: boolean; // J7：basis=resume、分数≥80、证据充足
  scoreMuted: boolean; // J12：只在 prep.match_low_conf
  evidencedSkillCount: number;
  coveredWeight: number;
  gapCount: number;
  strengths: string[];
  improvements: string[];
  skills: ScoredPrepSkill[];
}

/** 合计不是 100 时按比例归一为整数（最大余数，同分取更小下标），总和正好 100。全 ≤0 则保持 0。 */
export function normalizePrepWeights(weights: readonly number[]): number[] {
  const ints = weights.map((w) => (Number.isFinite(w) && w > 0 ? Math.round(w) : 0));
  const sum = ints.reduce((a, b) => a + b, 0);
  if (sum <= 0 || sum === 100) return sum === 100 ? ints : ints.map(() => 0);
  const exact = ints.map((w) => (w * 100) / sum);
  const floors = exact.map((x) => Math.floor(x));
  let left = 100 - floors.reduce((a, b) => a + b, 0);
  const order = exact
    .map((x, i) => ({ i, frac: x - (floors[i] ?? 0) }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (const row of order) {
    if (left <= 0) break;
    floors[row.i] = (floors[row.i] ?? 0) + 1;
    left -= 1;
  }
  return floors;
}

function roundUnits(units: number): number {
  if (units <= 0) return 0;
  return Math.floor((units + POINT_DENOM / 2) / POINT_DENOM);
}

function usable(type: EvidenceType, input: PrepScoreInput): boolean {
  if (type === 'resume') return input.hasResume;
  if (type === 'self') return input.hasSelf;
  return type === 'entry';
}

export function scorePrepMatch(input: PrepScoreInput): PrepScore {
  const weights = normalizePrepWeights(input.weights.map((w) => w.weight));
  const raw = input.skills ?? [];
  let units = 0;
  let evidenced = 0;
  let covered = 0;
  let sawEntry = false;

  const skills: ScoredPrepSkill[] = input.weights.map((skill, i) => {
    const name = skill.name.trim();
    const hit = raw.find((s) => s.name.trim() === name);
    const evidence = (hit?.evidence ?? []).filter((ev) => usable(ev.type, input));
    let level: SkillLevel = hit?.level ?? 'gap';
    if (evidence.length === 0) level = 'gap';
    else if (level === 'mastered' && evidence.every((ev) => ev.type === 'entry')) level = 'partial';
    let coeffNum = 0;
    if (evidence.length > 0) {
      coeffNum = Math.max(...evidence.map((ev) => COEFF_NUM[ev.type]));
      evidenced += 1;
      covered += weights[i] ?? 0;
      units += (weights[i] ?? 0) * LEVEL_NUM[level] * coeffNum;
      if (evidence.some((ev) => ev.type === 'entry')) sawEntry = true;
    }
    return {
      name,
      kind: skill.kind,
      weight: weights[i] ?? 0,
      level,
      coefficient: coeffNum / 10,
      evidence: evidence.map((ev) => ({ ...ev })),
    };
  });

  const basis: MatchBasis = input.hasResume
    ? 'resume'
    : sawEntry
      ? 'kb'
      : input.hasSelf
        ? 'self'
        : 'none';
  const gapCount = skills.filter((s) => s.level === 'gap').length;
  const strengths = skills.filter((s) => s.level === 'mastered').map((s) => s.name);
  const improvements = skills.filter((s) => s.level !== 'mastered').map((s) => s.name);
  const shared = {
    basis,
    evidencedSkillCount: evidenced,
    coveredWeight: covered,
    gapCount,
    skills,
  };

  if (basis === 'none') {
    return {
      ...shared,
      score: null,
      confidence: null,
      notice: 'prep.match_guide',
      high: false,
      scoreMuted: false,
      strengths: [],
      improvements,
    };
  }

  const score = Math.max(0, Math.min(100, roundUnits(units)));
  // openapi：basis≠resume 时 confidence 必为 low。PRD 的 prep.match_low_conf 只在 basis=resume。
  // DEFECT: openapi 把 low 写成该文案。无简历只出 prep.match_no_resume。字段按 openapi，文案按 PRD。
  const thin = evidenced < 3 || covered < 50;
  const confidence: MatchConfidence = basis !== 'resume' || thin ? 'low' : 'normal';
  const lowConf = basis === 'resume' && confidence === 'low';
  const high = basis === 'resume' && confidence === 'normal' && score >= 80;
  const notice: MatchNotice = lowConf
    ? 'prep.match_low_conf'
    : basis !== 'resume'
      ? 'prep.match_no_resume'
      : high
        ? 'prep.match_high'
        : null;

  return {
    ...shared,
    score,
    confidence,
    notice,
    high,
    scoreMuted: lowConf,
    strengths,
    improvements,
  };
}
