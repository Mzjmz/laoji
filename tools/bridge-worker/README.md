# bridge worker

本机领取循环。纯 Node 18+，没有依赖，不进 web 构建。不申请迁移，也不连数据库。`0019_bridge_job` 只允许在本地库和测试库执行，生产迁移清单不含它（见 `docs/ops/上线runbook.md` 第 1.4 节）。不要对生产启动这个进程。

进程必须无窗口：不弹终端，不打开浏览器。子进程用 `windowsHide`（CREATE_NO_WINDOW），`shell: false`。

## 环境

| 变量 | 作用 |
|---|---|
| `LLM_BRIDGE_URL` | staging 或本地 origin，例如 `https://staging.example` |
| `LLM_BRIDGE_TOKEN` | `Authorization: Bearer` 的值。不要写进仓库或日志 |
| `BRIDGE_WORKER_ID` | 请求头 `x-bridge-worker`，最长 128。缺省 `w-<pid>` |
| `BRIDGE_WT_DIR` | 每个任务的目录和日志根。缺省 `D:\codeSpace\BigModel\laoji\wt`。不要指向只读的 F: |
| `BRIDGE_DEV_SLOTS` | 开发槽数量，缺省 6。领取前只数本进程拉起且尚未退出的子进程，不数机器上其它 grok.exe。满了就不领取 |
| `GROK_BUILD_BIN` | 缺省 `C:\Users\pc\.grok\bin\grok.exe` |
| `GROK_BUILD_ARGS` | JSON 字符串数组。占位符 `{prompt}`、`{cwd}`。缺省 `["-p","{prompt}","--always-approve","--cwd","{cwd}"]` |

`prompt` 为 `Read <任务文件> and follow it exactly, then exit.`。任务文件是工作目录里的 `TASK.md`。`qa` 与 `chat` 的 TASK.md 要求纯文本回答，不写 `json_schema`，`RESULT.json` 只有 `content` 文本。其它 kind 的 TASK.md 仍是 `payload_redacted`。Build 把结果写到同一目录的 `RESULT.json`。子进程的 stdout/stderr 只进该目录的 `build.log`。worker 自己的 `bridge-worker.log` 每行只有 `job_id` 和 `status`。入队前和回传前都查手机号、邮箱、身份证。

空闲或网络错误时退避 5 秒，之后每次加 1 秒，15 秒封顶。处理完一个任务后回到 5 秒。单任务超过 15 分钟就放弃，回传 `{ ok: false, error: "timeout" }`（调用方映射 `AI_TIMEOUT`）。回传前再查手机号、邮箱、身份证，命中则回传 failed，不附正文。401 退出。

`/complete` 收到 200 结束；409 记 `conflict` 后结束；400、404、410 以及其它非 408/429 的 4xx 记真实状态码后放下，回到领取。只有网络错误、5xx、408、429 才退避（带最多 1 秒抖动），最多 5 次且总时长不超过 5 分钟，然后记 `give_up`。HTTP 响应不会记成 `network_error`。

## 无窗口启动

Windows：

```powershell
Start-Process node -ArgumentList worker.mjs -WindowStyle Hidden
```

计划任务用隐藏设置：

```powershell
$settings = New-ScheduledTaskSettingsSet -Hidden
$action = New-ScheduledTaskAction -Execute node -Argument worker.mjs -WorkingDirectory $PSScriptRoot
Register-ScheduledTask -TaskName LaojiBridgeWorker -Action $action -Settings $settings -Trigger (New-ScheduledTaskTrigger -AtStartup)
```

macOS / Linux：

```sh
nohup node worker.mjs >/dev/null 2>&1 &
```
