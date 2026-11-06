# JD / 简历评测夹具

main 上没有评测目录。`eval/injection` 与 `eval/prep` 属于尚未合并的任务，这里不依赖它们。

岗位说明和简历都是虚构的。姓名用样本甲到样本辛，公司是北岸数据、澄明科技、青禾零售、南桥软件。文本里没有手机、邮箱、证件号、住址或生日。联系方式写成「已脱敏」。

回答放在 `recorded/`。`pass.jsonl` 八条都符合夹具。`mixed.jsonl` 有三条故意不合格的录制：引用不在原文、摘要里出现手机号、分数超出 0–100。脚本只读这些文件，不调用模型，也不发网络请求。

从仓库根目录：

```
node eval/fixtures/report.mjs --cases eval/fixtures/cases.jsonl --responses eval/fixtures/recorded/mixed.jsonl --out-dir <目录>
```

写出 `<目录>/report.json` 和 `<目录>/report.md`。JSON 含用例数、通过数、失败数、`pass_rate` 和 `failed_cases`。Markdown 含通过率和失败样例摘要。全部通过时退出码 0，有失败样例时退出码 1。

`--live`，或回答的 `source` 不是 `recorded` / `mock`，退出码 2，不写报告。
