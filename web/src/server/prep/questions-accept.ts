import type { Obj } from '@/server/http/validate';
import { quoteMatchesSource } from '@/server/prep/match-service';
import { QUESTION_CATEGORIES, type QuestionCategory } from '@/server/prep/questions';

type Basis = 'resume' | 'entry' | 'jd';

export interface StoredQuestion {
  id: string;
  category: QuestionCategory;
  stem: string;
  skill: string;
  basis: Basis;
  entry_ids: string[];
  points: string[];
  status: 'unpracticed';
}

class QuestionOutputError extends Error {}

function asRec(v: unknown): Obj | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : null;
}

function parseContent(content: string): unknown {
  const trimmed = content.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/.exec(trimmed);
  return JSON.parse(fenced?.[1] ?? trimmed) as unknown;
}

interface RawQuestion {
  category: QuestionCategory;
  stem: string;
  skill: string;
  basis: Basis;
  entry_ids: string[];
  quote: string;
  points: string[];
}

/** 题量、六类和字段不齐都算生成失败，由调用方释放 questions_daily。 */
function parseQuestions(content: string): RawQuestion[] {
  let data: unknown;
  try {
    data = parseContent(content);
  } catch {
    throw new QuestionOutputError();
  }
  const list = asRec(data)?.questions;
  if (!Array.isArray(list)) throw new QuestionOutputError();
  const out: RawQuestion[] = [];
  for (const item of list) {
    const rec = asRec(item);
    const category = rec?.category;
    const basis = rec?.basis;
    if (
      !rec ||
      typeof category !== 'string' ||
      !QUESTION_CATEGORIES.includes(category as QuestionCategory)
    ) {
      throw new QuestionOutputError();
    }
    if (basis !== 'resume' && basis !== 'entry' && basis !== 'jd') throw new QuestionOutputError();
    const stem = typeof rec.stem === 'string' ? rec.stem.trim() : '';
    const skill = typeof rec.skill === 'string' ? rec.skill.trim() : '';
    if (!stem || !skill || [...stem].length > 500 || [...skill].length > 80) {
      throw new QuestionOutputError();
    }
    const points = Array.isArray(rec.points)
      ? rec.points.filter(
          (point): point is string => typeof point === 'string' && point.trim().length > 0,
        )
      : [];
    if (!points.length) throw new QuestionOutputError();
    const entryIds = Array.isArray(rec.entry_ids)
      ? rec.entry_ids.filter((id): id is string => typeof id === 'string')
      : [];
    out.push({
      category: category as QuestionCategory,
      stem,
      skill,
      basis,
      entry_ids: entryIds,
      quote: typeof rec.quote === 'string' ? rec.quote : '',
      points: points.slice(0, 8).map((point) => point.trim()),
    });
  }
  if (out.length < 10 || out.length > 20) throw new QuestionOutputError();
  for (const category of QUESTION_CATEGORIES) {
    if (!out.some((question) => question.category === category)) throw new QuestionOutputError();
  }
  return out;
}

function settleBasis(
  raw: RawQuestion,
  resume: { text: string } | null,
  entries: Map<string, string>,
  generic: boolean,
): { basis: Basis; entry_ids: string[]; dropped: boolean } {
  if (generic || raw.basis === 'jd') {
    return { basis: 'jd', entry_ids: [], dropped: raw.basis !== 'jd' };
  }
  if (raw.basis === 'resume') {
    const ok = resume != null && quoteMatchesSource(raw.quote, resume.text);
    return ok
      ? { basis: 'resume', entry_ids: [], dropped: false }
      : { basis: 'jd', entry_ids: [], dropped: true };
  }
  const ids = raw.entry_ids.filter((id) => {
    const text = entries.get(id);
    return text != null && quoteMatchesSource(raw.quote, text);
  });
  if (!ids.length) return { basis: 'jd', entry_ids: [], dropped: true };
  return { basis: 'entry', entry_ids: ids, dropped: false };
}

/** quote 对不上来源时把 basis 改成 jd，并丢掉 entry_ids。不保存 quote。 */
export function acceptQuestions(
  content: string,
  resume: { text: string } | null,
  entries: Map<string, string>,
  generic: boolean,
): { questions: StoredQuestion[]; dropped: number; kept: number } {
  const raw = parseQuestions(content);
  let dropped = 0;
  let kept = 0;
  const questions = raw.map((item) => {
    const basis = settleBasis(item, resume, entries, generic);
    if (basis.dropped) dropped += 1;
    if (basis.basis === 'resume' || basis.basis === 'entry') kept += 1;
    const stored: StoredQuestion = {
      id: crypto.randomUUID(),
      category: item.category,
      stem: item.stem,
      skill: item.skill,
      basis: basis.basis,
      entry_ids: basis.entry_ids,
      points: item.points,
      status: 'unpracticed',
    };
    return stored;
  });
  return { questions, dropped, kept };
}
