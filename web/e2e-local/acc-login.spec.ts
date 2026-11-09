/** 串行、PM 排窗、不得在老板试用时跑。不删数据。TRIAL_URL 默认 http://127.0.0.1:3001，无 webServer。X-01..04 在 acc-helpers。 */
import { confirmRole, expect, loginOnly, logoutAndBack, test } from './acc-helpers';

test.describe.configure({ mode: 'serial' });
test('L-01 邮箱验证码登录后刷新仍离开登录页', async ({ page, context }) => { test.setTimeout(180_000); await loginOnly(page, context, 'A'); await page.reload(); await expect(page).not.toHaveURL(/\/login/); });
test('L-02 选择数据仓库后刷新仍在知识库', async ({ page, context }) => { test.setTimeout(180_000); await confirmRole(page, context); });
test('L-04 退出后刷新仍在登录页，再登录仍能进入', async ({ page, context }) => { test.setTimeout(180_000); await loginOnly(page, context, 'A'); await logoutAndBack(page, context); });
