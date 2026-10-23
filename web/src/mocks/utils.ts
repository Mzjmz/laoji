import { HttpResponse } from 'msw';
import type { ErrorCode } from '@/lib/errors';
export const MOCK_BASE = '*/api/v1';
/** 扁平错误体 { code, message, details? }（openapi Error）。 */
export const err = (
  status: number,
  code: ErrorCode,
  details?: Record<string, unknown>,
  headers?: Record<string, string>,
) => HttpResponse.json({ code, message: code, details, request_id: 'mock' }, { status, headers });
