'use client';
import { XiaojiMini, XiaojiPose, type Pose } from '@/components/ui/Xiaoji';
import { t, type CopyKey } from '@/lib/i18n';

/** prep-states 30 格：S30、S36、J1–J26（J16、J19 分 a/b）。失败和引导态不放小己。 */
export const PREP_CELL_IDS = [
  'S30',
  'S36',
  'J1',
  'J2',
  'J3',
  'J4',
  'J5',
  'J6',
  'J7',
  'J8',
  'J9',
  'J10',
  'J11',
  'J12',
  'J13',
  'J14',
  'J15',
  'J16a',
  'J16b',
  'J17',
  'J18',
  'J19a',
  'J19b',
  'J20',
  'J21',
  'J22',
  'J23',
  'J24',
  'J25',
  'J26',
] as const;
export type PrepCellId = (typeof PREP_CELL_IDS)[number];

type PoseKind = Pose | 'mini' | 'none';
const SPEC: Record<PrepCellId, { pose: PoseKind; copies: CopyKey[]; notes?: string[] }> = {
  S30: { pose: 'none', copies: ['prep.no_card'] },
  S36: { pose: 'none', copies: ['quota.exhausted'] },
  J1: { pose: 'none', copies: ['prep.match_no_resume', 'prep.upload_resume_cta'] },
  J2: { pose: 'none', copies: ['prep.match_guide'], notes: ['上传简历', '写自述', '去记录'] },
  J3: { pose: 'none', copies: ['prep.q_generic'] },
  J4: { pose: 'think', copies: ['prep.generating'] },
  J5: { pose: 'none', copies: ['prep.failed'] },
  J6: { pose: 'none', copies: ['prep.jd_too_short', 'prep.self_intro_limit'] },
  J7: { pose: 'happy', copies: ['prep.match_high'] },
  J8: { pose: 'none', copies: ['prep.too_fast'] },
  J9: { pose: 'none', copies: [], notes: ['新建岗位卡'] },
  J10: { pose: 'none', copies: ['prep.step_failed'], notes: ['重试此步', '0%'] },
  J11: { pose: 'none', copies: ['prep.upload_hint'] },
  J12: { pose: 'none', copies: ['prep.match_low_conf'] },
  J13: { pose: 'mini', copies: ['prep.cross_border'] },
  J14: {
    pose: 'none',
    copies: ['prep.resume_redact_failed', 'prep.match_no_resume'],
    notes: ['重新上传'],
  },
  J15: { pose: 'none', copies: ['prep.job_cards_full'] },
  J16a: { pose: 'none', copies: ['prep.retry_limit_card'], notes: ['重新生成'] },
  J16b: { pose: 'none', copies: ['prep.retry_limit_user'], notes: ['重新生成'] },
  J17: { pose: 'none', copies: ['prep.resume_pending'] },
  J18: { pose: 'none', copies: ['prep.delete_card_confirm'] },
  J19a: { pose: 'none', copies: ['prep.resume_updated'] },
  J19b: { pose: 'none', copies: ['prep.resume_updated_free'] },
  J20: { pose: 'none', copies: ['prep.card_deleted'] },
  J21: { pose: 'none', copies: ['prep.resume_parse_failed'], notes: ['重新上传'] },
  J22: { pose: 'none', copies: ['prep.resume_delete_confirm'] },
  J23: { pose: 'none', copies: ['prep.retry_expired'], notes: ['重新生成'] },
  J24: { pose: 'none', copies: ['prep.task_in_progress'] },
  J25: { pose: 'none', copies: ['prep.regenerate_confirm'], notes: ['取消', '确认'] },
  J26: { pose: 'none', copies: ['prep.resume_upload_disabled'] },
};

function copyText(key: CopyKey) {
  if (key === 'quota.exhausted' || key === 'quota.warn80')
    return t(key, { 功能: '岗位解析', n: 0 });
  return t(key);
}

/** 状态板一格。活页面用同一套文案 key，不在这里放业务请求。 */
export function PrepStateCell({ id }: { id: PrepCellId }) {
  const spec = SPEC[id];
  return (
    <section
      data-cell={id}
      data-testid="prep-cell"
      className="rounded bg-card p-4 text-sm text-ink"
    >
      <p className="mb-1 text-xs text-fg-3">{id}</p>
      {spec.pose === 'mini' && <XiaojiMini />}
      {spec.pose !== 'mini' && spec.pose !== 'none' && <XiaojiPose pose={spec.pose} size={96} />}
      {spec.copies.map((key) => (
        <p key={key} data-copy-key={key}>
          {id === 'J17' && (
            <span
              aria-hidden
              className="mr-2 inline-block h-2 w-2 animate-pulse rounded-pill bg-primary"
            />
          )}
          {copyText(key)}
        </p>
      ))}
      {spec.notes?.map((n) => (
        <span key={n} className="mr-2 text-fg-2">
          {n}
        </span>
      ))}
    </section>
  );
}

export function PrepStateBoard() {
  return (
    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
      {PREP_CELL_IDS.map((id) => (
        <PrepStateCell key={id} id={id} />
      ))}
    </div>
  );
}
