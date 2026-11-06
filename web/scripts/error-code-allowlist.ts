/** T52-02：错误码扫描的已知例外。T52-01 已在本 stack，FEATURE_DISABLED 409 例外已删除。 */
export const ERROR_CODE_ALLOWLIST: readonly {
  kind: 'respond' | 'description' | 'msw';
  code: string;
  status: number | null;
  expected: number | null;
  file?: string;
  reason: string;
}[] = [];
