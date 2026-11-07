import type { components } from '@/api/generated/schema';

type JobCard = components['schemas']['JobCard'];

/** 卡片上的界面提示。openapi 没有这个字段，mock 附在 JobCard 上，刷新后仍在。 */
export type PrepNotice =
  | 'pending'
  | 'parse_failed'
  | 'redact_failed'
  | 'updated'
  | 'updated_free'
  | 'retry_expired'
  | 'retry_limit_card'
  | 'retry_limit_user'
  | 'too_fast'
  | 'circuit';

/** 备战清单条目。id 是正式字段（字符串），勾选和「去补笔记」都靠它。 */
export interface PrepChecklistItem {
  id: string;
  text: string;
  done: boolean;
  target_category_id?: string | null;
}

export type PrepCard = Omit<JobCard, 'plan' | 'j14_free_pending'> & {
  /** 列表没有这一列。缺省按 false，调用方不要写死。 */
  j14_free_pending?: boolean;
  notice?: PrepNotice | null;
  plan?:
    | (Omit<NonNullable<JobCard['plan']>, 'checklist'> & {
        checklist?: PrepChecklistItem[];
      })
    | null;
};

export interface PrepReservation {
  status: 'reserved' | 'settled' | 'released';
  phase: 'running' | 'awaiting_retry';
  taskId: string;
  leaseToken: string;
  releaseReason?: string;
  acceptedAt: number;
  expiresAt: number;
  charged: boolean;
}
