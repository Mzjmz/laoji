import { HttpResponse } from 'msw';
import type { ErrorCode } from '@/lib/errors';
export const MOCK_BASE = '*/api/v1';
/** 扁平错误体 { code, message, details, request_id }（openapi Error）。details 缺省为 {}，避免 JSON 丢掉该字段。 */
export const err = (
  status: number,
  code: ErrorCode,
  details?: Record<string, unknown>,
  headers?: Record<string, string>,
) =>
  HttpResponse.json(
    { code, message: code, details: details ?? {}, request_id: 'mock' },
    { status, headers },
  );
