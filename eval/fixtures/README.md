# JD / 简历评测夹具

`eval/injection` 与 `eval/prep` 是另外两组评分夹具。本目录不读取它们，也不调用模型。

岗位说明和简历都是虚构的。姓名用样本甲到样本辛，公司是北岸数据、澄明科技、青禾零售、南桥软件。文本里没有手机、邮箱、证件号、住址或生日。联系方式写成「已脱敏」。

回答放在 `recorded/`。`pass.jsonl` 八条都符合夹具。`mixed.jsonl` 有三条故意不合格的录制：引用不在原文、摘要里出现手机号、分数超出 0–100。脚本只读这些文件，不调用模型，也不发网络请求。

从仓库根目录：

```
node eval/fixtures/report.mjs --cases eval/fixtures/cases.jsonl --responses eval/fixtures/recorded/mixed.jsonl --out-dir <目录>
```

写出 `<目录>/report.json` 和 `<目录>/report.md`。JSON 含用例数、通过数、失败数、`pass_rate` 和 `failed_cases`。Markdown 含通过率和失败样例摘要。全部通过时退出码 0，有失败样例时退出码 1。

`--live`，或回答的 `source` 不是 `recorded` / `mock`，退出码 2，不写报告。

## 匹配服务端桥接

`web/tests/server/prep/match-eval-bridge.test.ts` 读取本目录 8 组合成样本。它直接注入 `MockProvider`、`MockEmbedder` 和内存仓库，调用 `generateMatch`（`charge: true`、`requireReady: true`，与 `POST /job-cards/{id}/match` 相同），做证据校验并落库。写出的 `bridge-out/outputs.jsonl` 来源是 `mock`，不是 `recorded/pass.jsonl` 的拷贝。接着调用上面的 `report.mjs`。另有一条不在这 8 组里的无依据 quote，服务端丢掉，不写入这份输出。

在 `web/` 下：

```
npx vitest run tests/server/prep/match-eval-bridge.test.ts
```

生成 `eval/fixtures/bridge-out/outputs.jsonl`、`report.json`、`report.md`。报告记下基线 SHA、mock 来源、样本数、通过率和失败原因。同样本再跑一次，三份文件不变。

合成样本 + mock 的服务端/评分链回归，不代表真模型质量达标。真模型质量评测仍是单独步骤，本批不调用、不花钱。不改 injection、fabrication、consistency 的阈值，也不加同义样本。
