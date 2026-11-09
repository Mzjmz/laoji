# 附录 F × error-codes.json × 源码文案键对账

待 PM 汇总、老板裁定。本文件只列差异和建议，不改 PRD、不改 `docs/spec/error-codes.json`、不改生成物、不改 `web/src`。

对照基线：产品树 `a7b119e630e4a69f0ce91183c2e2a7ff16aaafd6`。附录 F 取 PRD v2.7.16（`D:\codeSpace\BigModel\laoji\docs\prd\当前版\PRD-v2.7.md`，该文件不在产品 git 树里）行 902–999，表体 906–998，93 个键。`docs/spec/error-codes.json` 的 `copy` 有 104 个键（对象在第 2–107 行）。

核对结果：

- 附录 F 的 93 个键，json 都有。同键文案逐字相同，0 处差异。
- json 比附录 F 多 11 个键。下面按键列出。
- `prep.evidence_jd` 两边都有。附录 F 第 957 行备注为「原『AI 扩展』，已弃用」。`web/src` 里除生成物 `web/src/lib/generated/error-map.ts:67` 外没有引用这个键。与附录 F 的弃用一致，不是本清单的差异项。

建议只写选项，不在本任务里落地：

- **a** 把该键补进附录 F。
- **b** 从 json 和源码删掉该键，或改用附录 F 已有的键。
- **c** 维持现状，并注明这是例外。

生成物 `web/src/lib/generated/error-map.ts` 照 json 抄了一份。下面的「源码」指手写的 `web/src`，不含这份生成物。测试里对 `COPY[...]` 的断言只锁文案字符串，不算界面调用。

## 1. json 多出的 11 个键

| 键 | 附录 F | json | 源码 file:line | 建议 |
|---|---|---|---|---|
| `profile.delete_by_email` | 无 | 有，`docs/spec/error-codes.json:97`。文案：「请发邮件至 mzpppplz@163.com 申请注销，我们核实后在 7 个工作日内处理，数据将被永久删除。」 | 设置页已显示。`web/src/app/settings/page.tsx:19-20` 用 `data-copy-key` 和 `t('profile.delete_by_email')`。 | **a**。b 会去掉已上屏的注销说明。c 让这句继续留在附录 F 之外。 |
| `config.load_failed` | 无 | 有，`docs/spec/error-codes.json:89`。文案：「登录配置加载失败，请重试」。 | 登录弹层已显示。`web/src/app/login/_components/EmailLoginDialog.tsx:58-59` 读 `LOCAL_COPY`，不读 `t()`。文案定义在 `web/src/lib/auth/copy.ts:6`。同文件第 2–3 行写着「不进生成物，等附录 F 收录后再改用 `t()`」。json 和生成物 `error-map.ts:90` 里已经有这个键，注释和 json 不一致。 | **a**。收录后另案把弹层改成 `t()` 并删掉 `LOCAL_COPY`。b 会去掉配置加载失败这句。c 维持 json 与 `LOCAL_COPY` 两份相同文案。 |
| `prep.title_too_long` | 无 | 有，`docs/spec/error-codes.json:45`；错误行 `docs/spec/error-codes.json:116`、`docs/spec/error-codes.md:125`（`VALIDATION_ERROR` 400，`field=title`，`reason=max_length*`）。文案：「岗位名称过长，请缩短后再试」。 | 客户端已显示。`web/src/components/prep/JobCardForm.tsx:183` 在岗位名超过 50 时写入该键，`:281` 用 `ErrorText` 渲染。服务端错误由 `web/src/lib/errors.ts:207` 映射，保存失败时经 `:211-212` 进 `localKey`，`:368` 渲染。 | **a**。b 要换成已有键或删掉这句红字。c 维持例外。 |
| `prep.company_too_long` | 无 | 有，`docs/spec/error-codes.json:43`；错误行 `:114`、`docs/spec/error-codes.md:123`（`field=company`，`reason=max_length*`）。文案：「公司名称过长，请缩短后再试」。 | 键的映射在 `web/src/lib/errors.ts:205`。保存接口返回该错误时，`JobCardForm.tsx:211-212` 写入 `localKey`，`:368` 显示。公司输入框（`:284`）没有客户端长度检查，不会在提交前主动显示这个键。 | **a**。b 要改映射或删掉这句。c 维持例外。 |
| `prep.jd_too_long` | 无 | 有，`docs/spec/error-codes.json:44`；错误行 `:115`、`docs/spec/error-codes.md:124`（`field=jd_text`，`reason=max_length*`）。文案：「JD 内容过长，请缩短后再试」。 | 服务端错误由 `web/src/lib/errors.ts:206` 映射，同样经 `JobCardForm.tsx:211-212` 和 `:368` 显示。客户端超长是另一条：`web/src/lib/prep/progress.ts:14` 的 `jdLengthIssue` 返回 `'long'`，`JobCardForm.tsx:186-189` 只把 `jdErr` 设为 `'long'` 并返回。JSX 只在 `jdErr === 'short'` 时渲染 `prep.jd_too_short`（`:300`），超长这条没有对应的 `ErrorText`。 | **a**（键本身）。客户端超长不显示该键，接线与否另案，本任务不改组件。b 会让服务端超长失去这句。c 维持例外。 |
| `space.empty` | 无 | 有，`docs/spec/error-codes.json:15`。文案：「还没有空间，先建一个吧」。 | `web/src` 没有这个键名。同句写死在 `web/src/app/knowledge/_components/EntryList.tsx:59`（S4 空态标题）。`web/tests/static/copy-literal-scan.test.ts:66-67` 以「pre-existing space.empty」豁免该字面量。 | **a**。句子已经上屏，补进附录 F 之后另案改成 `t()`。b 只删 json 键，硬编码句还在，豁免也要另案处理。c 维持「json 有键、界面不用键」。 |
| `category.empty` | 无 | 有，`docs/spec/error-codes.json:25`。文案：「{分类名} 还是空的」。 | `web/src` 没有这个键名。选中分类且没有条目时，`EntryList.tsx:109` 写的是 `` `${cat.name} 还是空的` ``（S5）。没有选中分类时是另一句「当前分类还没有条目」，不是这个键。 | **a**。与 `space.empty` 相同：先补附录 F，接线另案。b 只删 json 键，S5 的硬编码还在。c 维持现状。 |
| `entry.draft_overwrite_title` | 无 | 有，`docs/spec/error-codes.json:27`。文案：「恢复草稿」。 | `web/src` 没有这个键名。`web/src/app/knowledge/entries/_components/EntryEditor.tsx:59` 的按钮写死「恢复草稿」。`copy-literal-scan.test.ts:61-63` 以「pre-existing entry.draft_overwrite_title」豁免。 | **a**。按钮文案与键相同，补进附录 F 后另案改用键。b 删键后，按钮仍是硬编码，豁免要另案删。c 维持豁免。 |
| `entry.draft_overwrite_body` | 无 | 有，`docs/spec/error-codes.json:28`。文案：「服务端已有更新（版本 {n}），继续将覆盖」。 | `web/src` 没有这个键名，也没有这句。草稿条实际是 `EntryEditor.tsx:56`：「有 {时间} 自动保存的草稿，和当前内容不同」。 | **b**。这句没有调用点，界面用的是另一句。a 会把未上屏的句子写进附录 F。c 把未使用的键留在 json。 |
| `entry.draft_overwrite_confirm` | 无 | 有，`docs/spec/error-codes.json:29`。文案：「继续」。 | `web/src` 没有这个键名。草稿条的主按钮是「恢复草稿」（`EntryEditor.tsx:59`），不是「继续」。 | **b**。没有调用点。a 会把未使用的「继续」收进附录 F。c 留在 json。 |
| `entry.draft_overwrite_cancel` | 无 | 有，`docs/spec/error-codes.json:30`。文案：「取消」。 | `web/src` 没有这个键名。草稿条的次按钮是「丢弃」（`EntryEditor.tsx:62`）。编辑器另有「取消」（`:77`），那是离开编辑，不是这个键。 | **b**。没有调用点。a 会把未使用的「取消」收进附录 F。c 留在 json。 |

`web/tests/errors.test.ts:509-524` 断言上述若干键的 json 文案仍在 `COPY` 里。选 b 的键，以后删 json 时要一起改这组断言。本任务不改测试。

## 2. 两条口径

这两条不是文案键。a / b / c 在本节的含义是：a 改规格去对齐现有实现；b 改实现去对齐现有规格；c 维持两边不一致并注明例外。本任务哪一边都不改。

| 项 | 规格 | 实现 | 建议 |
|---|---|---|---|
| 导出缺 `space_id` 的状态码 | `docs/spec/error-codes.json` 里 11 行 `VALIDATION_ERROR` 的 `status` 都是 400（首行 `:109`）。`docs/spec/error-codes.md:118` 同样写 400。`api/openapi.yaml:25` 写「VALIDATION_ERROR: 400」。`api/openapi.yaml:1532-1533` 又写：`POST /exports` 的 422 在范围内没有条目时是 `EXPORT_EMPTY`；`scope=space` 且缺少 `space_id` 时仍是 `VALIDATION_ERROR`。 | `web/src/server/export/service.ts:16-24` 的 `Unprocessable` 错误码是 `VALIDATION_ERROR`，`status` 固定返回 422。缺 `space_id` 在 `:33-36` 抛出它。 | **a**。服务端注释和 openapi 的 422 描述已经把缺 `space_id` 定为 422，错误码仍是 `VALIDATION_ERROR`。a 是在 json / `error-codes.md` 为这一处补上 status 422，不改服务端。b 把 `:21-23` 改回 400，并改 openapi `:1533`，响应码会变。c 维持 json 写 400、服务端回 422。 |
| `DELETE /files` 的路径参数名 | `api/openapi.yaml:740` 的路径是 `/files/{fileId}`，参数名在 `:755` 为 `fileId`。客户端 `web/src/components/prep/JobCardForm.tsx:217` 调用的也是 `'/files/{fileId}'`，`params.fileId`。 | 路由目录是 `web/src/app/api/v1/files/[id]/route.ts`。`:6` 的参数类型是 `{ id: string }`，`:10` 读取 `(await params).id`。 | **c**。只是目录名和 openapi 参数名不同。请求路径形状一致，客户端跟的是 openapi 的 `fileId`。a 把 openapi 改成 `{id}` 会和客户端的 `fileId` 不一致。b 把目录改成 `[fileId]` 并改读 `params.fileId`，行为不变。 |

## 3. 复核命令

在产品树根目录执行。附录 F 路径按本机 PRD 当前位置。

键集合与同键文案（期望：附录 F 93，json 104，json 缺 0，文案差异 0，多出的键就是上表 11 个）：

```
python -c "import json,pathlib; p=pathlib.Path(r'D:\codeSpace\BigModel\laoji\docs\prd\当前版\PRD-v2.7.md').read_text(encoding='utf-8').splitlines(); f={}; [f.update({(c:=[x.strip() for x in ln.strip().strip('|').split('|')])[0]: c[1]}) for ln in p[905:998]]; j=json.loads(pathlib.Path('docs/spec/error-codes.json').read_text(encoding='utf-8'))['copy']; print(len(f), len(j), [k for k in f if k not in j], [k for k in j if k not in f], [k for k in f if k in j and j[k]!=f[k]])"
```

源码里有没有这 11 个键名（生成物和测试会命中；手写界面只应命中上表写明的文件）：

```
rg -n "profile.delete_by_email|config.load_failed|prep.title_too_long|prep.company_too_long|prep.jd_too_long|space.empty|category.empty|entry.draft_overwrite_" web/src web/tests docs/spec
```

两条口径：

```
rg -n "Unprocessable|status" web/src/server/export/service.ts
rg -n "VALIDATION_ERROR" docs/spec/error-codes.json docs/spec/error-codes.md api/openapi.yaml
rg -n "fileId" api/openapi.yaml web/src/components/prep/JobCardForm.tsx "web/src/app/api/v1/files/[id]/route.ts"
```

## 4. T84-03 待收录的两处硬编码

这两句还不是附录 F 的键，`docs/spec/error-codes.json` 和 `t()` 都没有。字面保持不动。建议 PM 收录后再另案接到 `t()`。本任务不接线，也不改附录 F、json 和生成物。

| 建议键 | 当前字面 | 源码 file:line | 建议 |
|---|---|---|---|
| `category.empty_all` | 当前分类还没有条目 | 未选分类时 `web/src/app/knowledge/_components/EntryList.tsx:110`。选中分类仍用已有的 `category.empty`。 | **a**。收录进附录 F 之后再改成 `t('category.empty_all')`。收录前不改字面。 |
| `common.load_more` | 加载更多 | `web/src/app/knowledge/_components/EntryList.tsx:177`，`web/src/app/knowledge/search/_components/SearchScreen.tsx:283`。进行中已经是 `common.loading`。 | **a**。收录后两处再改成 `t('common.load_more')`。收录前不改字面。 |
