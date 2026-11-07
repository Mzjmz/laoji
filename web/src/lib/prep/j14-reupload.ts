import type { PrepCard } from '@/lib/prep/types';

/**
 * 本会话里「刚从 J14 换上可用简历、免费次数还没用」的卡。
 * openapi 没有 notice，服务端也还没有「免费重生成待用」列（T53-01，无迁移）。
 * MSW 的 notice 仍走原来的格子；这里只补没有 notice 的那条。
 */
type Watch = { sawFailed: boolean; showFree: boolean };

const watches = new Map<string, Watch>();

function watchOf(id: string): Watch {
  const found = watches.get(id);
  if (found) return found;
  const next: Watch = { sawFailed: false, showFree: false };
  watches.set(id, next);
  return next;
}

function usableResume(card: PrepCard): boolean {
  if (card.redact_status === 'failed' || card.redact_status === 'pending') return false;
  return card.redact_status === 'ok' || card.has_resume === true;
}

/** 成功换上简历后记下：这张卡从 failed 过来，免费次数还没用。 */
export function markJ14Recovered(cardId: string) {
  watchOf(cardId).sawFailed = true;
}

export function resetJ14Recovery() {
  watches.clear();
}

/**
 * flag 仍为 false、没有 MSW notice，且本会话见过 failed 之后简历已可用。
 * 在渲染时调用，同一张卡重复调用结果不变。
 */
export function showsJ19bAfterJ14(card: PrepCard | null | undefined): boolean {
  if (!card?.id) return false;
  const watch = watchOf(card.id);
  if (card.j14_free_regen_used) {
    watch.sawFailed = false;
    watch.showFree = false;
  } else if (card.notice) {
    watch.showFree = false;
  } else if (card.redact_status === 'failed') {
    watch.sawFailed = true;
    watch.showFree = false;
  } else if (card.redact_status === 'pending') {
    watch.showFree = false;
  } else if (watch.sawFailed && usableResume(card)) {
    watch.showFree = true;
  }
  return watch.showFree && !card.notice && !card.j14_free_regen_used;
}
