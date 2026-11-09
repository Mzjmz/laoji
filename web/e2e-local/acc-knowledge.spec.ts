/** 串行、PM 排窗、不得在老板试用时跑。不删数据。TRIAL_URL 默认 http://127.0.0.1:3001，无 webServer。X-01..04 在 acc-helpers。K-08 只走到上传入口：直接保存不接收文件，落成条目是 K-07。 */
import { ask, editTitle, enter, expect, hiddenFromB, makeCategory, makeEntry, makeSpace, removeEntry, tag, test, uploadOnly, xssEntry } from './acc-helpers';

test.describe.configure({ mode: 'serial' });
test('K-01 新建空间后刷新仍在', async ({ page, context }) => { test.setTimeout(180_000); await enter(page, context); await makeSpace(page); });
test('K-02 新建分类后刷新仍在', async ({ page, context }) => { test.setTimeout(180_000); await enter(page, context); await makeCategory(page); });
test('K-03 粘贴条目直接保存后刷新仍在', async ({ page, context }) => {
  test.setTimeout(180_000); await enter(page, context); const title = `p${tag()}`; await makeEntry(page, title, '粘贴正文'); await page.reload();
  await expect(page.getByTestId('detail-title')).toContainText(title); await expect(page.getByTestId('detail-content')).toContainText('粘贴正文');
});
test('K-04 修改标题后刷新仍是新标题', async ({ page, context }) => { test.setTimeout(180_000); await enter(page, context); await editTitle(page); });
test('K-06 删除条目后刷新仍不在', async ({ page, context }) => { test.setTimeout(180_000); await enter(page, context); await removeEntry(page); });
test('K-08 上传文件后刷新入口仍在', async ({ page, context }) => { test.setTimeout(180_000); await enter(page, context); await uploadOnly(page); });
test('K-09 六类 XSS 保存并刷新后不执行', async ({ page, context }) => { test.setTimeout(180_000); await enter(page, context); await xssEntry(page); });
test('K-10 账号 B 刷新后仍看不到 A 的条目', async ({ page, context, browser }) => { test.setTimeout(180_000); await enter(page, context); await hiddenFromB(page, browser); });
test('Q-01 提问后刷新仍能看到问题', async ({ page, context }) => { test.setTimeout(360_000); await enter(page, context); await ask(page); });
