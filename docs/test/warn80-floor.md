# warn80 小上限（limit = 1..5）

本文记录服务层 `holdQuota` 成功后再 `settle` 时，一次性 `warn80` 落在第几次。不改产品代码。不重复 `web/tests/server/kb/svc-quota-warn80.test.ts`（Q7-03）。那份文件扫的是六项默认上限上 GET `/quota` 的粘性 `warn80`。

用例在 `web/tests/server/kb/svc-quota-warn80-floor.test.ts`。`qa_daily`、`organize_daily`、`ppt_daily` 走同一个 `holdQuota`，下表三键相同。`jobprep_daily` 与 `questions_daily` 的预留仍走 `quota_reserve`；warn80 行由迁移 `0015` 的 `quota_settle` 写入，不在这张表里。

## 怎么读「发出」

`settle` 的返回值 `warn80=true` 才算这一次发出。条件与 `0015` 的 `quota_settle` 相同：第 n 次 `n >= max(1, floor(limit * 0.8))`，并且当天 `quota_warn_log` 里还没有这一键。同日之后的结算返回 `false`。预留不写这行。

GET `/quota` 的 `warn80` 是粘性标记：一旦记过，或者已用已经过线，就保持 `true`，用尽（remaining = 0）也不改回 `false`。本表不把粘性标记当成「哪一次发出」。

trace 只含成功结算和紧接着的一次拒绝：`W` 是本次发出，`.` 是本次不发出，`x` 是再受理返回 429 `QUOTA_EXCEEDED`（不再发出）。

## 表

| limit | 发出的第几次 | 该次 remaining | 与用尽同一次 | trace | 性质 |
|---:|---:|---:|---|---|---|
| 1 | 1 | 0 | 是 | `Wx` | 现状。不另立规则 |
| 2 | 1 | 1 | 否 | `W.x` | 现状。不另立规则 |
| 3 | 2 | 1 | 否 | `.W.x` | 裁定：`ppt_daily=3` 第 2 次成功后提醒 |
| 4 | 3 | 1 | 否 | `..W.x` | 与 `floor(limit * 0.8)` 一致（3/4） |
| 5 | 4 | 1 | 否 | `...W.x` | 与 AC-16-6 的「5→4」一致 |

## limit = 1

唯一一次成功结算返回 `warn80=true` 且 `remaining=0`。下一次受理是 `QUOTA_EXCEEDED`，`quota_warn_log` 不再增加。所以 limit=1 的提醒和用尽落在同一次结算。`floor(1 * 0.8)=0`，实现用 `max(1, …)` 把门槛抬到第 1 次，因此会和用尽叠在一起。

## limit = 2

现状：第 1 次结算发出（`remaining=1`），第 2 次用尽且 `warn80=false`。`1/2` 低于 80%。本文只记录这个结果，不把它写成产品裁定，也不把它记成缺陷。

## ppt_daily = 3

默认上限是 3，测试不写覆盖。第 1 次 `warn80=false`、`remaining=2`；第 2 次 `warn80=true`、`remaining=1`；第 3 次 `warn80=false`、`remaining=0`。与 PRD AC-16-6「第 2 次成功后提醒（剩余 1/3）」一致。用尽之后 GET `/quota` 的粘性 `warn80` 仍为 `true`，但第 3 次结算本身不再发出。

## AC-08-5

AC-08-5 的默认问答上限是 50，第 40 次才到 80%。那一条在已有用例里，这里不重测。同一结算函数在把 `qa_daily` 收到 1..5 时，发出档与上表相同。limit=5 的第 4 次发出，对得上 AC-16-6 的「5→4」，也对得上 `routes-messages.test.ts` 里「额度 5 已用 3，本次结算首次到 80%」：结算前已用 3，这一次把已用写成 4。

## 缺陷

无。AC-16-6 写明的 30→24、10→8、5→4 和 `ppt_daily=3` → 第 2 次，服务层都按 `max(1, floor(limit * 0.8))` 落地。limit=1 与 limit=2 只记录现状。
