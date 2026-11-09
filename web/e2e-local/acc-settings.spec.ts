/** 串行、PM 排窗、不得在老板试用时跑。不删数据。TRIAL_URL 默认 http://127.0.0.1:3001，无 webServer。X-01..04 在 acc-helpers。 */
import { avatar, enter, legal, nickname, qaQuota, quotas, test } from './acc-helpers';

test.describe.configure({ mode: 'serial' });
test('S-01 保存昵称后刷新仍在', async ({ page, context }) => { test.setTimeout(180_000); await enter(page, context); await nickname(page); });
test('S-02 上传头像后刷新仍显示', async ({ page, context }) => { test.setTimeout(180_000); await enter(page, context); await avatar(page); });
test('S-04 六项额度刷新后数字不变', async ({ page, context }) => { test.setTimeout(180_000); await enter(page, context); await quotas(page); });
test('S-06 协议与隐私刷新后仍在', async ({ page, context }) => { test.setTimeout(180_000); await enter(page, context); await legal(page); });
test('Q-04 额度用完', async () => { test.setTimeout(120_000); test.skip(true, '人工：没有合法界面路径把额度用完，禁止写库制造耗尽'); });
test('Q-05 qa_daily 已用与预留和只读 quota_usage 一致', async ({ page, context }) => { test.setTimeout(180_000); await enter(page, context); await qaQuota(page); });
