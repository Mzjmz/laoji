/** T52-02：错误码扫描的已知例外。T52-01 合入 origin/main 后删掉 FEATURE_DISABLED 409 这一行。 */
export const ERROR_CODE_ALLOWLIST = [
  {
    kind: 'msw' as const,
    code: 'FEATURE_DISABLED',
    status: 409,
    expected: 403,
    file: 'web/src/mocks/prep/handlers.ts',
    reason:
      'T52-01 尚未合入 origin/main：MSW 押题关闭仍返回 409 FEATURE_DISABLED。合入后删除本行。',
  },
];
