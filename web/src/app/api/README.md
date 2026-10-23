Route handlers 放这里：公开接口 `src/app/api/v1/**/route.ts`（对应 openapi 2.2.0），内部接口 `src/app/api/internal/**`（不进 openapi，须鉴权）。业务逻辑写在 `src/server/`。
