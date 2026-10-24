/** 配置里的上限必须是整数。缺省时岗位卡 50、简历 20。 */
export function readLimit(value: unknown, fallback: number) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : fallback;
}

export function limitsFrom(cfg: { [key: string]: unknown } | null | undefined) {
  return {
    jobCardsMax: readLimit(cfg?.job_cards_max, 50),
    resumeFilesMax: readLimit(cfg?.resume_files_max, 20),
  };
}
