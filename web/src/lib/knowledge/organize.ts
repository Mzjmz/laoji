/**
 * 整理请求层：现在后端同步返回（≤60s），页面只调 runOrganize。
 * 以后换成 202 + 轮询时，只需新增一个 OrganizeTransport 并切换 defaultTransport，页面不改。
 */
import { postOrganize, type OrganizeBody, type OrganizeResult } from './api';

export type OrganizeTransport = (
  body: OrganizeBody,
  signal?: AbortSignal,
) => Promise<OrganizeResult>;

/** 同步：POST /organize 200 直接给结果 */
export const syncTransport: OrganizeTransport = (body, signal) => postOrganize(body, signal);

// TODO(BE): 若改为 202 { task_id } + GET /organize/{taskId} 轮询，在此实现 pollTransport（间隔沿用 FE-A POLL_MS）
let defaultTransport: OrganizeTransport = syncTransport;
export const setOrganizeTransport = (t: OrganizeTransport) => {
  defaultTransport = t;
};

export function runOrganize(
  body: OrganizeBody,
  opts: { signal?: AbortSignal; transport?: OrganizeTransport } = {},
) {
  return (opts.transport ?? defaultTransport)({ allow_split: true, ...body }, opts.signal);
}

export type Duplicate = NonNullable<OrganizeResult['duplicates']>[number];

/** duplicates 按 items 下标分组：AI 对比 / 结果卡上逐条提示「疑似重复」（只提示不合并，裁定 A6） */
export function duplicatesByIndex(r: Pick<OrganizeResult, 'duplicates'>) {
  const m = new Map<number, Duplicate[]>();
  for (const d of r.duplicates ?? []) {
    if (d.item_index === undefined) continue;
    m.set(d.item_index, [...(m.get(d.item_index) ?? []), d]);
  }
  return m;
}
