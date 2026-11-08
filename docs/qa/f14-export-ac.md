# F14 导出验收

PRD v2.7.5 附录 E 里本轮点名的服务端验收（F14，另含 AC-G-11 的导出重名一句）。用例在 `web/tests/server/export/ac-f14.test.ts`。zip 用 `web/tests/server/export/unzip.ts` 读 central directory。该文件里下表每一条都是普通 `it`，没有 `it.fails`。本文只更正文档，不改导出实现，也不改配额接线。

AC-G-11 里分类、标签、要点、详解、作者、大纲、昵称的长度拒绝不在本轮（分别属于 F04 / F05 / F11 / F12 / F15）。

| AC | 用例 |
|---|---|
| AC-14-1 | `web/tests/server/export/ac-f14.test.ts`：`AC-14-1 两个空间共 10 条，zip 内为空间/分类/标题.md` |
| AC-14-1 | `web/tests/server/export/ac-f14.test.ts`：`AC-14-1 每个文件都有 YAML front matter` |
| AC-14-2 | `web/tests/server/export/ac-f14.test.ts`：`AC-14-2 标题中的「/」在文件名里变成「_」` |
| AC-14-3 | `web/tests/server/export/ac-f14.test.ts`：`AC-14-3 没有条目时拒绝导出并提示 export.empty` |
| AC-14-4 | `web/tests/server/export/ac-f14.test.ts`：`AC-14-4 超过 24 小时返回 GONE 与 export.link_expired` |
| AC-14-5 | `web/tests/server/export/ac-f14.test.ts`：`AC-14-5 当天第 6 次导出被拒绝` |
| AC-G-11 | `web/tests/server/export/ac-f14.test.ts`：`AC-G-11 重名标题生成「标题(2).md」` |

## 服务端怎么对上条文

- AC-14-1：两个空间各 5 条，共 10 条。路径必须是 `空间/分类/标题.md`，不能在段落后面再加 id。每个 `.md` 以 YAML front matter（`---` … `---`）开头。front matter 里要能看到该条目的 id、标签、难度、来源、创建时间、更新时间（存库原值，不规定键名）。分隔线之后的正文含问题、要点、详解。
- AC-14-2：标题 `二分/查找` 只占路径的最后一段，这一段含 `二分_查找`，不含 `/`。正文仍保留标题里的 `/`。
- AC-14-3：没有任何未删除条目时，导出不成功、不结算 `export_daily`、不上传 zip。错误经 `resolveError(..., 'export')` 得到 `export.empty`（「还没有可导出的条目」）。按钮置灰是设置页的事，这里不测页面。
- AC-14-4：成功导出的 `expires_at` 是完成时刻加 24 小时。差 1 毫秒仍返回下载链接。超过该时刻 `GET` 为 410 `GONE`，`resolveError(..., 'export')` 为 `export.link_expired`（「导出链接已过期」）。
- AC-14-5：默认 `export_daily` 为 5。前 5 次成功并结算，第 6 次 `429 QUOTA_EXCEEDED`，`details.key=export_daily`、`limit=5`、`remaining=0`，不再建任务。
- AC-G-11：同一分类下两条标题都是「标题」。zip 里两个文件的文件名是 `标题.md` 和 `标题(2).md`，两篇正文都在。

## 状态

对照 `web/tests/server/export/ac-f14.test.ts` 现在的写法：AC-14-1 的两条（路径 `空间/分类/标题.md`，以及 YAML front matter）、AC-14-2、AC-14-3、AC-14-4、AC-14-5、AC-G-11 都是 `it`，不是 `it.fails`。上一节是这些用例正在断言的条文。
