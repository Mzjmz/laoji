import type { ReactNode } from 'react';
import { XiaojiPose, type Pose } from './Xiaoji';
/** 空态（S4/S5/S9/S30 等）：可选小己姿态；pose=null 时不放小己（面试准备失败/引导态）。 */
export function EmptyState({
  pose = 'empty',
  title,
  action,
}: {
  pose?: Pose | null;
  title: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-4 py-16 text-center">
      {pose && <XiaojiPose pose={pose} />}
      <p className="text-sm text-fg-2">{title}</p>
      {action}
    </div>
  );
}
