/**
 * 测试用的场景注入。reset 会清空卡片、文件和配额。
 */
import type { PrepCard, PrepNotice } from '@/lib/prep/types';
import {
  JOB_CARDS_MAX_DEFAULT,
  RESUME_FILES_MAX_DEFAULT,
  RESUME_TEXT,
  blankRec,
  cards,
  clearPrepStore,
  fileView,
  files,
  iso,
  makeFile,
  publish,
  shanghaiDate,
  st,
  type FailStep,
} from './state';

export const mockPrep = {
  reset() {
    cards.clear();
    files.clear();
    clearPrepStore();
    st.clock = () => Date.now();
    st.scenario = '';
    st.stickyFail = null;
    st.forceLowConf = false;
    st.kbHit = false;
    st.citeEntry = null;
    st.uploadEnabled = true;
    st.questions = false;
    st.p1b = false;
    st.p1d = false;
    st.cardsMax = JOB_CARDS_MAX_DEFAULT;
    st.resumeFilesMax = RESUME_FILES_MAX_DEFAULT;
    st.limit = 10;
    st.used = 0;
    st.reserved = 0;
    st.warnDays = [];
    st.userRetries = 0;
    st.cardRetryMax = 3;
    st.userRetryMax = 10;
    st.hits = [];
    st.pendingNotice = null;
    st.events = [];
    st.retryDay = '';
  },
  setScenario(s: string) {
    st.scenario = s;
  },
  setClock(fn: () => number) {
    st.clock = fn;
  },
  setQuota(q: { used?: number; reserved?: number; limit?: number }) {
    if (q.used != null) st.used = q.used;
    if (q.reserved != null) st.reserved = q.reserved;
    if (q.limit != null) st.limit = q.limit;
  },
  setUploadEnabled(v: boolean) {
    st.uploadEnabled = v;
  },
  setQuestionsEnabled(v: boolean) {
    st.questions = v;
  },
  setFeatures(f: { p1b?: boolean; p1d?: boolean; questions?: boolean }) {
    if (f.p1b != null) st.p1b = f.p1b;
    if (f.p1d != null) st.p1d = f.p1d;
    if (f.questions != null) st.questions = f.questions;
  },
  setKbHit(v: boolean) {
    st.kbHit = v;
  },
  setCiteEntry(entry: { id: string; quote: string } | null) {
    st.citeEntry = entry;
  },
  setJobCardsMax(n: number) {
    st.cardsMax = n;
  },
  setResumeFilesMax(n: number) {
    st.resumeFilesMax = n;
  },
  setRetryCounts(q: { cardId?: string; card?: number; user?: number }) {
    st.retryDay = shanghaiDate(st.clock());
    if (q.user != null) st.userRetries = q.user;
    if (q.cardId && q.card != null) {
      const rec = cards.get(q.cardId);
      if (rec) rec.retryCount = q.card;
    }
  },
  stickyFail(step: FailStep) {
    st.stickyFail = step;
  },
  seedFile(over: { filename?: string; text?: string } = {}) {
    const text = over.text ?? RESUME_TEXT;
    const f = makeFile('resume', over.filename ?? 'cv.txt', text.length, 'ok');
    f.extracted_text = text;
    f.resume_text_redacted = text;
    files.set(f.id, f);
    return fileView(f);
  },
  seed(over: Partial<PrepCard> = {}) {
    const rec = blankRec(over);
    if (over.notice === 'redact_failed') rec.hadRedact = true;
    cards.set(rec.card.id!, rec);
    return publish(rec);
  },
  seedCount(n: number) {
    const ids: string[] = [];
    for (let i = 0; i < n; i++) {
      const rec = blankRec({ title: `岗位${i + 1}`, updated_at: iso(st.clock() - i * 1000) });
      cards.set(rec.card.id!, rec);
      ids.push(rec.card.id!);
    }
    return ids;
  },
  setNotice(id: string, notice: PrepNotice | null) {
    const rec = cards.get(id);
    if (!rec) return;
    rec.card.notice = notice;
    if (notice === 'redact_failed') {
      rec.hadRedact = true;
      rec.card.redact_status = 'failed';
    }
  },
  quota: () => ({ used: st.used, reserved: st.reserved, limit: st.limit }),
  warnDays: () => [...st.warnDays],
  reservation: (id: string) => cards.get(id)?.reservation ?? null,
  history: (id: string) => cards.get(id)?.history ?? [],
  snapshot: (id: string) => cards.get(id)?.snapshot ?? null,
  file: (id: string) => files.get(id) ?? null,
  events: () => st.events,
  retries: (id: string) => ({ card: cards.get(id)?.retryCount ?? 0, user: st.userRetries }),
  cardIds: () => [...cards.keys()],
};
