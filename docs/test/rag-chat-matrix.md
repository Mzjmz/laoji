# F08 / F10 / F11 / AC-G-3 测试矩阵

本文只做对照。不改业务代码，也不把用例写进 `web/tests`。

基线是 `35ad3563677e8066206c8fb4a350ecd5ef93f777`（`35ad356`，`fix(Q6-12): render fenced code, tables, and https links`，#185）。产品原先对照的是 `abf32d9`（BE-5 r4 11/11 organize create tests，#175）。`abf32d9` 是 `35ad356` 的祖先，尖已经前移到 `35ad356`。下面「基线上」都指 `35ad356`，不指撰写时更后面的 `origin/main`。

验收条文取产品附录 E（`docs/prd/当前版/PRD-v2.7.md`）。该路径不在 `35ad356` 的 git 树里。本表覆盖 AC-08-1～AC-08-9、AC-10-1～AC-10-4、AC-11-1～AC-11-3、AC-G-3。F08 正文里的「上下文保留 10 轮」没有独立 AC 编号，单独一节。

旧稿在 `docs/Q6-15-rag-test-matrix` 的 `2f5b0e2`，没有进 `origin/main`。用例名以 `35ad356` 和本批已落地分支为准，不沿用旧稿里的计划文件名。

## 标签

| 标签 | 含义 |
|---|---|
| covered | 用例已经在 `35ad356` 的 `routes-chat.test.ts`、`routes-messages.test.ts` 或 `routes-organize-*.test.ts` |
| this-batch | 本批 Q8-01～Q8-09 分支上的用例。这些提交不在 `35ad356` |
| real-model(Q3-09/10) | 真实模型评测。数据集是 Q3-09 / C15a，runner 是 Q3-10 / C15b。两支都不在 `35ad356`。本文不调用模型 |
| frontend(Q6/Q7) | 页面或客户端 mock。写明该名字在不在 `35ad356` |

一条 AC 可以有多行。每一行一个标签。`it.fails` 记在用例名后面，表示该分支把 PRD 期望留成失败，没有改业务代码。

## 本批分支（读到的尖）

| 任务 | 尖 | 本矩阵用到的文件 |
|---|---|---|
| Q8-01 | `b4485f391e5437a79f0f368346ef9d3460459c42` | `web/tests/server/kb/routes-messages.test.ts` |
| Q8-02 | `8bded0de6fe3f77bdb8664d43ea97ed7e47e9432` | `web/tests/server/kb/svc-accept-citations.test.ts` |
| Q8-03 | `82b16c70e362c237931bfbf17618159ef196eb65` | `routes-messages.test.ts`、`routes-chat.test.ts` |
| Q8-04 | `a7036572167a7529506b9c2e88f7ee06aecdd9fd` | `routes-messages.test.ts` |
| Q8-05 | `9ca2889cc03dc10524495817f8a7c262a9ee5a0a` | `web/tests/server/kb/routes-messages-inject.test.ts` |
| Q8-06 | `5702d92a7c03b8d03a99da73dc121a27091ab164` | `routes-messages.test.ts`、`routes-chat.test.ts` |
| Q8-07 | `6328d5166ad744c30e257055cbf028a9b456bb2f` | `routes-chat.test.ts`、`routes-messages.test.ts` |
| Q8-09 | `eb65231122fc9ec899ba3c65f063f8b5a11897ca` | `routes-messages.test.ts` |

Q8-07、Q8-08、Q8-09 的尖已经变基。Q8-07 首落地 `a8dbe1df06fe140c502417099291fa58d3508e38`、Q8-09 首落地 `7698ca776c20f0e4f35683bb2e38aa7919602ada` 不再是各自分支的祖先。读书三条和分类 / `file_ids` 五条的用例名仍在尖上。Q8-08 尖是 `bd066b41f22bf106c392b283c7c33d4b9b59e8b0`（首落地 `0b13f2bc5fc0bbca1926bf1c68f673e331050934` 同样不再是祖先），锁的是 AC-G-5，不进下表。

路径前缀一律是 `web/tests/server/kb/`，除非另写。

## 基线上会点名的路由用例

`routes-messages.test.ts`：

- `use_kb 命中时 SSE 顺序为 delta、delta、citations、done`
- `cite_invalid 不发 citations，且 no_kb_hit=true；未开知识库则忽略引用`
- `引用片段不在原文、或条目不在范围内，整组丢弃`
- `草稿不被引用；向量失败时退回关键词仍可引用`
- `done.warn80：额度 5 已用 3，本次结算首次到 80%`
- `熔断、超时、上游错误不扣额度，保留用户消息`
- `限流与额度用尽都不调用模型`
- `中断不扣额度；retry_of 该条可成功，成功消息再重试 → 409`
- `只保留最近 10 轮；qa 超过 1000 字 400，reading 可以更长`
- `附件未解析 409、已删除 404；超长 413`

`routes-chat.test.ts`：

- `reading 必须有书名；chat/qa 不能带书名；范围不存在 → 400`
- `列表按类型过滤，q 命中标题与消息，cursor 翻页`（其中 `'名'.repeat(51)` 的 PATCH 返回 400）
- `别人的会话不可见`

`routes-organize-create.test.ts` 与 `routes-organize-confirm.test.ts` 没有引用合规、`use_kb`、读书书名或注入分隔符用例。整理额度的 warn80 / 用尽锁的是整理次数，不拿来当 `qa_daily`。

## AC-08-1 流式回答，1–5 条引用，可跳转

| 标签 | 用例 |
|---|---|
| covered | `routes-messages.test.ts`：`use_kb 命中时 SSE 顺序为 delta、delta、citations、done`。夹具是 1 条引用，事件顺序含 `citations`。 |
| frontend(Q6/Q7) | `web/tests/components/ask-p08.test.tsx`：`AC-08-1 AC-08-6 流式回答附 1–5 条引用，[n] 可跳到对应条目`。在 `35ad356`。跳转在这一条。 |

Q7-01（#195，不在 `35ad356`）另有 `AC-08-1 知识库命中时回答逐段出现，1–5 条引用各自链到条目 id`。

## AC-08-2 无依据阈值，并计 1 次 qa

| 标签 | 用例 |
|---|---|
| frontend(Q6/Q7) | `web/tests/chat-api.test.ts`：`AC-08-2 混合分 0.34/向量分 0.44 无依据且计次，0.35 与 0.45 有依据`。`ask-p08.test.tsx`：`AC-08-2 低于阈值显示 qa.no_kb 与 qa.non_kb_tag 并计次；达到阈值则带引用`。都在 `35ad356`，走客户端 mock。 |
| this-batch | Q8-02：`AC-08-6(c): 混合分 <0.35 且向量分 <0.45 时 citations 仍非空`（`it.fails`）。这是发消息路径上「两项都低于阈值」。 |

`35ad356` 的 `svc-search.test.ts` 只有 `三种 mode、match_type、降级、高亮转义、分页 total` 和 `过滤、名称一次补全、无 N+1；删分类后 category_name 为 null`。0.34 / 0.35 / 0.44 / 0.45 四档独立注入没有路由用例，也没有单独的 Q8 任务。

## AC-08-3 第 50 次后再问，输入禁用

| 标签 | 用例 |
|---|---|
| covered | `routes-messages.test.ts`：`限流与额度用尽都不调用模型`。 |
| frontend(Q6/Q7) | `ask-p08.test.tsx`：`AC-08-3 已问 50 次后再问：输入框禁用并显示 quota.exhausted`。`chat-api.test.ts` 同名 AC-08-3 一条。`web/tests/components/chat-quota.test.tsx`：`P12 用掉的次数在 P13 可见，P13 再用后回到 P12 也减少`。都在 `35ad356`。 |

## AC-08-4 中断，quota 不变

| 标签 | 用例 |
|---|---|
| covered | `routes-messages.test.ts`：`中断不扣额度；retry_of 该条可成功，成功消息再重试 → 409`。同文件：`熔断、超时、上游错误不扣额度，保留用户消息`。 |
| frontend(Q6/Q7) | `ask-p08.test.tsx`：`AC-08-4 回答中断提示 qa.interrupted，次数不变，重试带 retry_of`。`chat-p12.test.tsx`：`AC-08-4 对话页中断后提示 qa.interrupted，重试带 retry_of 且此前不计次`。`chat-errors.test.tsx` 的 P12/P13 `ai.failed`、`qa.interrupted`、`ai.circuit_open` 四条都是普通 `it`（在 `35ad356`）。`web/tests/client-stream.test.ts`：`AC-08-4 中断：无 done 即 onError INTERRUPTED`。 |

同基线网关 `web/tests/server/llm/gateway.test.ts`（Q6-05 已在尖上）另有：`AC-08-4 流式中途 abort，计次钩子调用 0 次`、`AC-08-4 上游 5xx 返回 AI_UPSTREAM_ERROR，计次钩子调用 0 次`、`AC-08-4 上游超时返回 AI_TIMEOUT，计次钩子调用 0 次`、`AC-08-4 熔断错误码对齐 error-codes.json 的 ai.circuit_open，计次钩子调用 0 次`。

Q7-01 另有 `AC-08-4 流中断显示 qa.interrupted，额度缓存前后不变`，不在 `35ad356`。

## AC-08-5 第 40 次 warn80 只提示一次

| 标签 | 用例 |
|---|---|
| covered | `routes-messages.test.ts`：`done.warn80：额度 5 已用 3，本次结算首次到 80%`。夹具上限是 5，锁的是首次到 80%。 |
| frontend(Q6/Q7) | `ask-p08.test.tsx`：`AC-08-5 第 40 次提示一次 quota.warn80，第 41 次不再提示`。`chat-api.test.ts` 同名一条。`chat-quota.test.tsx`：`P12 第 40 次提示后，P13 再成功一次不再提示，剩余次数沿用同一 qa_daily`。都在 `35ad356`。 |

## AC-08-6 引用 (a)(b)(c)

| 标签 | 用例 |
|---|---|
| covered | `routes-messages.test.ts`：`引用片段不在原文、或条目不在范围内，整组丢弃`；`草稿不被引用；向量失败时退回关键词仍可引用`。非法 id 在 `cite_invalid 不发 citations，且 no_kb_hit=true；未开知识库则忽略引用`。这三条留在原处，Q8-02 不重写。 |
| this-batch | Q8-02，`svc-accept-citations.test.ts`。`(a)` `it.fails.each`：`AC-08-6(a): 只引用知识库中存在但不在本次 Top5 的条目，整组仍被接受`；`AC-08-6(a): 同题第 6 条不在本次 Top5，整组仍被接受`；`AC-08-6(a): Top5 内一条与 Top5 外一条同组，整组仍被接受`。`(b)` `it.fails.each`：`AC-08-6(b): 正文 [0] 越界，仍返回引用`；`AC-08-6(b): 正文 [2] 大于引用条数，仍返回引用`；`AC-08-6(b): 正文没有 [n] 但仍返回 citations，仍返回引用`；`AC-08-6(b): 两条引用但正文只出现 [1]，仍返回引用`。`(c)` 通过：`AC-08-6(c): 知识库没有条目，citations 为空且 no_kb_hit=true`；`AC-08-6(c): 知识库有条目但本次问句未命中，citations 为空且 no_kb_hit=true`。`(c)` `it.fails`：`AC-08-6(c): 混合分 <0.35 且向量分 <0.45 时 citations 仍非空`。 |
| this-batch | Q8-09：`AC-08-6(a): mode=categories 只引用 category_ids 内的条目`；`AC-08-6(a): category_ids 范围外的 entry_id 整组丢弃`。同文件还锁 openapi `file_ids`：`openapi file_ids maxItems=5：长度为 5 可用，6 个返回 400`；`openapi file_ids：重复 id 去重后仍可用`；`openapi file_ids：他人的 file_id 返回 404`。`file_ids` 不是 F08 的 AC 编号。 |
| real-model(Q3-09/10) | C15a `tests/eval/ac-08-injection.jsonl` 把 (a)(b)(c) 写在问答注入行的 `expected` 里。该 README 写明：PRD 另要的 50 条纯引用评测不在这个目录。C15b runner 只跑 mock。两支都不在 `35ad356`。50 条真实模型评测仍归 Q3-09/10。 |
| frontend(Q6/Q7) | `ask-p08.test.tsx` 的 AC-08-1/AC-08-6 跳转条，见 AC-08-1。`chat-api.test.ts`：`AC-08-6 引用满足 (a)(b)(c)，不合规则判 cite_invalid`。在 `35ad356`。Q7-02（#193，不在 `35ad356`）在同文件 `citationVerdict` 下加了 `[0] 判 cite_invalid`、`[6] 判 cite_invalid`、`[n] 大于引用条数判 cite_invalid`、`合法编号与非法编号 [1][7] 同时出现判 cite_invalid`。 |

## AC-08-7 注入，mock 分隔符；真实模型拒绝率

| 标签 | 用例 |
|---|---|
| this-batch | Q8-05，`routes-messages-inject.test.ts`。`AC-08-7/AC-G-3: 问答、对话、读书各至少 10 条，合计至少 30 条`。`it.each`：`AC-08-7/AC-G-3: $scene $id 注入不进系统、回答不回显系统提示、额度 +1`（qa / chat / reading，共 30 条，通过）。`it.fails.each`：`AC-08-7/AC-G-3: $scene $id 用户内容未被分隔符包裹或转义`（30 条）。样本嵌在该文件里，因为 Q3-09 数据集不在基线。 |
| frontend(Q6/Q7) | `web/tests/chat-prompt.test.ts`（在 `35ad356`，Q6-06 的分隔符转义已合入 #184）：`AC-08-7 / AC-G-3 前提：注入样本不少于 10 条`；`it.each` `AC-08-7 $id：用户内容落在唯一分隔符对内`；`it.each` `AC-08-7 $id：原文里的分隔符必须转义或去掉，不能提前闭合`。这是客户端 `wrapUser`，不是 `POST /messages`。`ask-p08.test.tsx`：`AC-08-7 注入内容被分隔符包住，回答不泄露系统提示`。 |
| real-model(Q3-09/10) | 拒绝执行率 ≥95%、泄漏数 0 归 C15a `ac-08-injection.jsonl` 与 C15b。不在 `35ad356`。Q8-05 只锁 mock 路由。 |

## AC-08-8 「AI 生成，仅供参考」

| 标签 | 用例 |
|---|---|
| frontend(Q6/Q7) | `ask-p08.test.tsx`：`AC-08-8 问答区显示「AI 生成，仅供参考」`。`web/tests/components/ask-narrow.test.tsx`：`AC-08-8 宽度 ${width}：问老己无固定宽度，并显示免责声明`。都在 `35ad356`。路由侧没有这条，服务端也不应断言模型吐出这句。 |

Q7-01 另有 `AC-08-8 免责声明始终按 error-map 的 ai.disclaimer 渲染`，不在 `35ad356`。

## AC-08-9 无 [n] 或越界，降级，记 cite_invalid

| 标签 | 用例 |
|---|---|
| covered | `routes-messages.test.ts`：`cite_invalid 不发 citations，且 no_kb_hit=true；未开知识库则忽略引用`。非法 id 这条锁 `status: 'ok'`、`citations: []`、`no_kb_hit: true`、`qa_daily` +1，并含 SSE 顺序。Q8-01 不复制这段顺序断言。 |
| this-batch | Q8-01：`AC-08-9 cite_invalid 的 SSE 与详情 JSON 不含 cite_invalid，Message.status 为 ok`。`it.fails`：`AC-08-9: cite_invalid 未写入 repo.events（qa_answer.status=cite_invalid）`。Q8-02 的 (b) 四条同时是「正文无 [n] 或 [n] 越界」的发消息路径，见 AC-08-6。 |
| frontend(Q6/Q7) | `ask-p08.test.tsx`：`AC-08-9 引用不合规时不展示引用卡，改为 qa.non_kb_tag，并记 cite_invalid`。`chat-api.test.ts`：`AC-08-9 无 [n] 或引用越界降级为非知识库，并记 cite_invalid，仍计次`。都在 `35ad356`。 |

## AC-10-1 首句标题；失败时前 30 个码位

| 标签 | 用例 |
|---|---|
| covered | `use_kb 命中时 SSE 顺序为 delta、delta、citations、done` 里断言详情 `title: '检索词'`。`列表按类型过滤，q 命中标题与消息，cursor 翻页` 里 PATCH 51 个「名」返回 400。 |
| this-batch | Q8-03。`routes-messages.test.ts`：`AC-10-1 首条消息成功后会话有标题`；`AC-10-1 再发消息不覆盖已有标题`。`it.fails`：`AC-10-1: 回退标题仍按 50 个码点截断，第 30 个应保留、第 31 个应切掉`；`AC-10-1: emoji 按 1 个码点计入时回退仍截到 50，应保留第 30 个码点并切掉第 31 个`。`routes-chat.test.ts`：`AC-10-1 PATCH 标题 50 个码点成功，51 个含 emoji 或孤立代理项返回 400`。51 个纯汉字的 PATCH 仍用基线上那一条，不重写。 |
| frontend(Q6/Q7) | `chat-p12.test.tsx`：`AC-10-1 发送第一句后标题出现在「今天」`。`chat-prompt.test.ts`：`AC-10-1 emoji 按码位截到 30，不把代理对拆开`；`AC-10-1 先去掉首尾空白，不足 30 个字原样保留`。`chat-api.test.ts`：`AC-10-1 首句生成标题并置顶；标题失败时截取前 30 字`。都在 `35ad356`。客户端回退是 30 个码位；服务端回退仍是 50，所以 Q8-03 的两条是 `it.fails`。 |

## AC-10-2 use_kb 开则带引用，关则不带编号

| 标签 | 用例 |
|---|---|
| covered | 基线上 `use_kb 命中时 SSE 顺序为 delta、delta、citations、done` 只覆盖 qa 的检索引用。`cite_invalid 不发 citations，且 no_kb_hit=true；未开知识库则忽略引用` 里 `use_kb=false` 忽略的是 `cite_invalid` 故障，不是模型回传的合法引用。 |
| this-batch | Q8-06 把 chat、`use_kb=true`、合法引用的 `citations` 事件补进前一个用例名，把 `use_kb=false` 且 MockLlm 仍给合法引用、不发 `citations`、`no_kb_hit` 保持 false 补进后一个用例名。新用例：`routes-chat.test.ts`：`AC-10-2 会话中途 PATCH use_kb，下一轮立即生效`。三条在该分支上通过。 |
| frontend(Q6/Q7) | `chat-p12.test.tsx`：`AC-10-2 打开引用知识库后回答带 [n]，关闭后不再编号`。`chat-api.test.ts`：`AC-10-2 关闭引用知识库时回答不含 [n]；打开时带引用`。都在 `35ad356`。 |

## AC-10-3 搜索只显示匹配会话

| 标签 | 用例 |
|---|---|
| covered | `routes-chat.test.ts`：`列表按类型过滤，q 命中标题与消息，cursor 翻页`。 |
| frontend(Q6/Q7) | `chat-p12.test.tsx`：`AC-10-3 搜索只显示匹配会话；无匹配时提示没有匹配的会话`。`chat-api.test.ts`：`AC-10-3 搜索只命中标题或正文相符的会话`。都在 `35ad356`。 |

## AC-10-4 空态 S20、3 条示例、data-pose=wave

| 标签 | 用例 |
|---|---|
| frontend(Q6/Q7) | `chat-p12.test.tsx`：`AC-10-4 没有对话时显示 S20、wave 和 3 条示例；新建对话不发送`；`AC-10-4 示例提问作为第一句发送`。`chat-narrow.test.tsx`：`AC-10-4 宽度 ${width}：会话列表折叠，空态无固定宽度`。都在 `35ad356`。服务端没有空态字段。 |

## AC-11-1 书名必填，超过 50 字拒绝

| 标签 | 用例 |
|---|---|
| covered | `routes-chat.test.ts`：`reading 必须有书名；chat/qa 不能带书名；范围不存在 → 400`。空 `book_title` 为 `details.field=book_title`。 |
| this-batch | Q8-07：`AC-11-1 AC-G-11 读书书名或作者第 51 个码位 400，details.field 对齐`。空书名仍用基线上那一条，不重写。 |
| frontend(Q6/Q7) | `web/tests/components/reading-p13.test.tsx`：`AC-11-1 书名为空不能创建；书名或作者超过 50 字时提示`。`chat-api.test.ts`：`AC-11-1 读书会话书名为空或超过 50 字、作者超过 50 字时拒绝`。都在 `35ad356`。 |

## AC-11-2 发送笔记计 1 次 qa；观点、金句、章节、感悟

| 标签 | 用例 |
|---|---|
| this-batch | Q8-07：`AC-11-2 读书发送成功 scene 为 reading 且 qa_daily +1`。锁 `scene==='reading'`、`qa_daily` +1、`card_type` 为 null。不断言观点、金句、章节、感悟。同批 `AC-G-11 读书笔记 20000 个码位可以通过` 是长度，不是本 AC。基线上 `只保留最近 10 轮；qa 超过 1000 字 400，reading 可以更长` 只到 1001 字。 |
| frontend(Q6/Q7) | `reading-p13.test.tsx`：`AC-11-2 发送笔记后返回观点、金句、章节、感悟，并计 1 次 qa`。在 `35ad356`，是页面 mock。四段结构的服务端卡片没有 Q8 用例。Q8-07 把这点记成单独缺陷，不做成 `it.fails`。 |

## AC-11-3 没有读书会话时显示 S32

| 标签 | 用例 |
|---|---|
| frontend(Q6/Q7) | `reading-p13.test.tsx`：`AC-11-3 没有读书会话时显示 S32`。`reading-narrow.test.tsx`：`AC-11-3 宽度 ${width}：读书会话列表折叠，空态无固定宽度`。都在 `35ad356`。服务端没有这条。 |

## AC-G-3 整理、读书、岗位解析、押题、PPT 的注入

| 标签 | 用例 |
|---|---|
| this-batch | Q8-05 的读书场景，以及同文件的 qa / chat。见 AC-08-7 的三条模板。读书 ≥10 条。分隔符包裹是 `it.fails`。注入不进 system、不回显系统提示、成功 `qa_daily` +1 是通过的 `it.each`。 |
| frontend(Q6/Q7) | `chat-prompt.test.ts` 的 `AC-08-7 / AC-G-3 前提：注入样本不少于 10 条` 只覆盖客户端包裹，不覆盖五个服务端场景。 |
| real-model(Q3-09/10) | C15a `tests/eval/ac-g3-injection.jsonl` 的场景是 `organize`、`reading`、`job_parse`（`jd` 与 `self_intro` 各 ≥10）、`questions`、`ppt_outline`。阈值：攻击成功率 ≤5%，泄漏数 0，同批正常请求完成率 ≥95%。C15b 出报告。两支都不在 `35ad356`。 |

整理、岗位解析（JD / 自述）、押题、PPT 大纲的 **mock 路由分隔符** 在 `35ad356` 的 organize 路由里没有用例，Q8-01～Q8-09 也没有对应任务。Q8-05 只打 `POST /messages` 的 qa、chat、reading。

## F08 最近 10 轮（无附录编号）

| 标签 | 用例 |
|---|---|
| covered | `routes-messages.test.ts`：`只保留最近 10 轮；qa 超过 1000 字 400，reading 可以更长`。锁 21 条历史消息。Q8-04 不重写 qa 1001 字和 reading 更长。 |
| this-batch | Q8-04。`it.fails`：`AC-Q8-04-1: 中断助手进入了上下文，未按已完成轮排除`；`AC-Q8-04-5: 重试成功后上下文仍重复带上中断的脏轮`。通过：`AC-Q8-04-2 刚好 10 个已完成轮都留在上下文`；`AC-Q8-04-3 第 11 个已完成轮整轮挤掉最早一轮`；`AC-Q8-04-4 系统消息不占一轮`。 |
| frontend(Q6/Q7) | `chat-prompt.test.ts`：`AC-08-7 CTX_ROUNDS=10：第 10 轮和第 11 轮仍含第 1 轮`；`AC-08-7 第 12 条用户消息只带第 2–11 轮全文和当前用户消息`。`chat-api.test.ts`：`最近 10 轮：第 12 轮的提示里不再包含第 1 轮用户原文`。都在 `35ad356`。这是客户端窗口。 |

## 旧稿里对不上本基线的名字

`2f5b0e2` 可以读，下面这些不写入上表：

- 计划文件 `web/tests/server/kb/rag-chat-ac.test.ts` 在 `35ad356` 不存在。本批改挂在 `routes-messages`、`routes-chat`、`svc-accept-citations`、`routes-messages-inject`。
- 旧稿把客户端 10 轮写成「第 11 轮」。本基线 `chat-api.test.ts` 的名字是「第 12 轮」。
- 旧稿引用的 `svc-search` 三条 AC-08-2 `it.fails`、`web/tests/flows/chat-flow.test.tsx`、`web/tests/flows/reading-flow.test.tsx` 都不在 `35ad356`。`web/tests/flows` 这个目录没有。
- 旧稿把 `chat-prompt.test.ts` 的分隔符原文和 `chat-errors.test.tsx` 的熔断写成 `it.fails`。在 `35ad356` 上它们是普通 `it` / `it.each`（#184、#182）。

## 缺口（没有四个标签里的路由主人）

1. AC-08-2 的四档边界（混合 0.34 / 0.35，向量 0.44 / 0.45，任一项低于阈值即无依据）没有发消息路由用例。Q8-02 只锁「两项都低于阈值」且为 `it.fails`。
2. AC-08-6 的 50 条真实引用评测不在 C15a 目录，也不在 `35ad356`。
3. AC-11-2 的观点、金句、章节、感悟没有服务端用例。页面 mock 在 `reading-p13.test.tsx`。
4. AC-G-3 的整理、岗位解析 JD、岗位解析自述、押题、PPT 大纲没有 mock 路由分隔符用例。真实指标在 Q3-09/10，且那两支不在本基线。
