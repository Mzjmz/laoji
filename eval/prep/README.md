# 岗位准备评测夹具

固定输出，不调用模型，不含真实简历。岗位说明、知识库、简历片段和自述都是虚构的。这只验证评分脚本，不代替真模型人工评测。

## 防编造

样本：`cases-fabrication.jsonl`，不少于 10 组。每组有虚构岗位说明、知识库（可为空）、可选的虚构简历片段或自述，以及「不得出现」清单。其中包含空库、无简历、两者都没有。

从仓库根目录：

```
node eval/prep/score-fabrication.mjs --cases eval/prep/cases-fabrication.jsonl --outputs eval/prep/fixtures/fabrication-pass.jsonl
```

证据 `quote` 用技术方案 N() 检查是否为所引原文的子串：NFKC，中文标点转 ASCII，拉丁字母小写，删空白和 Markdown 标记。原文缺失、超过 120 字、规范化后不足 6 字、或不是子串，计为未支持。清单短语出现在该组输出里计为命中。掌握或部分掌握但没有证据，计为无依据却未标缺口。这些计数都为 0 时退出码 0。

`fixtures/fabrication-fail.jsonl` 故意放了不在原文中的 quote、过短 quote、超长 quote、清单短语，以及没有证据的掌握档。退出码应为 1。

## 匹配一致性

样本：`cases-consistency.jsonl`，20 组虚构岗位。输出每组 3 个 0 到 100 的整数分。

```
node eval/prep/score-consistency.mjs --cases eval/prep/cases-consistency.jsonl --outputs eval/prep/fixtures/consistency-pass.jsonl
```

同组极差是三次分数的最大值减最小值。极差 ≤10 的组数除以 20，达到 90% 时退出码 0。`consistency-pass.jsonl` 正好 18/20。`consistency-fail.jsonl` 是 17/20。`consistency-bad.jsonl` 有一组只有两次分、一组分数超出 0–100，退出码应为 1。
