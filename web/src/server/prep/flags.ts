import 'server-only';
import type { Ctx } from '@/server/kb/context';
import type { Repo } from '@/server/kb/repo/types';
import { HttpError } from '@/server/http/respond';
import type { JobCardRepo } from '@/server/prep/repo/types';
import type { TestConfigKey } from '@/server/testConfig/keys';
import { resolveConfig } from '@/server/testConfig/resolve';
import { getTestConfigStore } from '@/server/testConfig/store';

/** 岗位解析 1b / 1d 与押题开关。不是 true 就不生成。 */
export interface PrepFlags {
  feature_p1_1b_enabled: boolean;
  feature_p1_1d_enabled: boolean;
  feature_questions_enabled: boolean;
}

const OFF = { feature_p1_1b_enabled: false, feature_p1_1d_enabled: false };
type SectionFlags = typeof OFF;
type SectionRepo = Repo & { getPrepSectionFlags?: () => Promise<SectionFlags> };

async function sectionsOf(repo: Repo): Promise<SectionFlags> {
  const read = (repo as SectionRepo).getPrepSectionFlags;
  if (!read) return OFF;
  const got = await read.call(repo);
  return {
    feature_p1_1b_enabled: got?.feature_p1_1b_enabled === true,
    feature_p1_1d_enabled: got?.feature_p1_1d_enabled === true,
  };
}

/**
 * 用户级测试覆盖 → 全局测试覆盖 → system_config → 代码默认 false。
 * 只影响新受理的请求；已写入的 config_snapshot 由读路径按快照裁剪。
 */
export async function readPrepFlags(ctx: Ctx): Promise<PrepFlags> {
  const sections = await sectionsOf(ctx.repo);
  const deps = {
    store: getTestConfigStore(),
    now: () => ctx.clock.now().getTime(),
    base: async (key: TestConfigKey) => {
      if (key === 'feature_p1_1b_enabled') return sections.feature_p1_1b_enabled;
      if (key === 'feature_p1_1d_enabled') return sections.feature_p1_1d_enabled;
      if (key === 'feature_questions_enabled') return ctx.repo.getFeatureQuestionsEnabled();
      return undefined;
    },
  };
  const [p1b, p1d, questions] = await Promise.all([
    resolveConfig('feature_p1_1b_enabled', ctx.userId, deps),
    resolveConfig('feature_p1_1d_enabled', ctx.userId, deps),
    resolveConfig('feature_questions_enabled', ctx.userId, deps),
  ]);
  return {
    feature_p1_1b_enabled: p1b === true,
    feature_p1_1d_enabled: p1d === true,
    feature_questions_enabled: questions === true,
  };
}

export type QuestionsOp = (ctx: Ctx, jobCardId: string, repo?: JobCardRepo) => Promise<Response>;
let questionsOp: QuestionsOp | null = null;

/** Q12-20 注册押题生成。未注册时即使开关打开也不预扣、不调模型。 */
export function setQuestionsOp(op: QuestionsOp | null): void {
  questionsOp = op;
}

/**
 * 开关关闭：403 FEATURE_DISABLED（openapi x-error-codes，feature_*）。
 * 该 operation 的 responses 未单列 403，不改契约。
 * 不读岗位卡、不预扣 questions_daily、不调用模型、不写 questions_json。
 */
export async function postQuestions(
  ctx: Ctx,
  jobCardId: string,
  repo?: JobCardRepo,
): Promise<Response> {
  const flags = await readPrepFlags(ctx);
  if (flags.feature_questions_enabled !== true) {
    throw new HttpError('FEATURE_DISABLED', '即将开放', { feature: 'feature_questions_enabled' });
  }
  const op = questionsOp;
  if (!op) {
    throw new HttpError('FEATURE_DISABLED', '即将开放', { feature: 'feature_questions_enabled' });
  }
  return op(ctx, jobCardId, repo);
}
