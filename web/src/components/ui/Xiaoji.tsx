/* eslint-disable @next/next/no-img-element -- 静态 PNG 资产，e2e 需断言 src 文件名 */
/** 小己资产（PRD §2.5）：pose 带 data-pose；mini / family 用 data-role，不带 data-pose。 */
export const POSE_ASSET = {
  wave: '/assets/xj-wave.png',
  think: '/assets/xj-think.png',
  happy: '/assets/xj-happy.png',
  done: '/assets/xj-done.png',
  empty: '/assets/empty.png',
  notfound: '/assets/xj-notfound.png',
  cheer: '/assets/xj-cheer.png',
} as const;
export type Pose = keyof typeof POSE_ASSET;
const POSE_ALT: Record<Pose, string> = {
  wave: '小己在打招呼',
  think: '小己在思考',
  happy: '小己很开心',
  done: '小己完成了',
  empty: '小己探头看空箱',
  notfound: '小己没找到',
  cheer: '小己在加油',
};
export function XiaojiPose({
  pose,
  size = 128,
  className,
}: {
  pose: Pose;
  size?: number;
  className?: string;
}) {
  return (
    <img
      src={POSE_ASSET[pose]}
      data-pose={pose}
      alt={POSE_ALT[pose]}
      width={size}
      height={size}
      className={className}
    />
  );
}
export function XiaojiMini({
  dark,
  size = 32,
  className,
}: {
  dark?: boolean;
  size?: number;
  className?: string;
}) {
  return (
    <img
      src={dark ? '/assets/xj-mini-v3-c-dark.png' : '/assets/xj-mini.png'}
      data-role="mini"
      alt="小己"
      width={size}
      height={size}
      className={className}
    />
  );
}
export const FAMILY = ['fam-orange2', 'fam-pink', 'fam-green'] as const;
export function XiaojiFamily({
  member,
  size = 96,
  className,
}: {
  member: (typeof FAMILY)[number];
  size?: number;
  className?: string;
}) {
  return (
    <img
      src={`/assets/${member}.png`}
      data-role="family"
      alt="小己家族"
      width={size}
      height={size}
      className={className}
    />
  );
}
/** 岗位插图（P03）：role-bigdata / role-dev / role-dw */
export function RoleArt({ role, size = 64 }: { role: 'bigdata' | 'dev' | 'dw'; size?: number }) {
  return <img src={`/assets/role-${role}.png`} alt="" aria-hidden width={size} height={size} />;
}
