import type { PrepCard } from '@/lib/prep/types';

/**
 * J19b 只认服务端持久字段 j14_free_pending。
 * 缺字段按 false。会话里「刚上传过」不能单独打开这一格。
 * MSW notice 由 CardStage 先画，这里看到 notice 就让路。
 */
type J14Card = Pick<
  PrepCard,
  'j14_free_pending' | 'j14_free_regen_used' | 'redact_status' | 'has_resume' | 'notice'
>;

function usableResume(card: J14Card): boolean {
  if (card.redact_status === 'failed' || card.redact_status === 'pending') return false;
  return card.redact_status === 'ok' || card.has_resume === true;
}

/** pending 为 true、免费次数未用、简历可用，且没有 mock notice。 */
export function showsJ19bAfterJ14(card: J14Card | null | undefined): boolean {
  if (!card) return false;
  if (card.notice) return false;
  if (card.j14_free_pending !== true) return false;
  if (card.j14_free_regen_used === true) return false;
  return usableResume(card);
}
