# 本地真实试用

在 `web` 目录启动。只读进程环境，不读不写 env 文件，不打印密钥，不杀已有进程。

```bash
rtk node ../scripts/local/trial.mjs --port 3001
```

登录页：`http://127.0.0.1:3001/login`
`SUPABASE_URL` 必须是本机 http 的 55321（127.0.0.1、localhost 或 `[::1]`）。还要有 `SUPABASE_ANON_KEY` 和 `SUPABASE_SERVICE_ROLE_KEY`。缺了只报变量名。Auth、REST、Storage 和 mailpit（55324）都要 200。云地址、staging（含 3100）和 production 直接拒绝。端口占用则退出，不杀进程。

子进程固定 `APP_ENV=dev`、`AUTH_USE_SUPABASE_OTP=true`、`PREP_REPO=supabase`、`PPT_REPO=supabase`，`NEXT_PUBLIC_API_MOCKING` 为空。

默认要显式设置 `LLM_PROVIDER`（xai、openai 或 deepseek）、对应密钥和本机 `*_BASE_URL`。不会静默改用 Mock。`LLM_MODE=mock` 拒绝启动。接线测试加 `--fixture http://127.0.0.1:<端口>/v1`，上游必须是本机 http，输出标明「合成结果，只验证接线」。停掉时只结束脚本打印的 pid 及其子进程。
