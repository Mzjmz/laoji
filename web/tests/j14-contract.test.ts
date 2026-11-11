import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ERROR_TABLE } from '@/lib/generated/error-map';
import { ERROR_STATUS } from '@/mocks/generated/routes';
import { ERROR_CODES } from '@/server/http/respond';

const spec = fs.readFileSync(path.resolve(__dirname, '../../api/openapi.yaml'), 'utf8');

function block(from: string, to: string) {
  const start = spec.indexOf(from);
  const end = spec.indexOf(to, start + from.length);
  return spec.slice(start, end);
}

describe('J14 公开契约', () => {
  it('openapi 错误码枚举和 x-error-codes 不再包含 RESUME_REDACT_FAILED', () => {
    const hits = spec.split('RESUME_REDACT_FAILED').length - 1;
    expect(hits).toBe(1);
    expect(spec).toContain(
      '2.3.2 2026-10-24: frozen change approved by architect - J14 redaction failure no longer 422 RESUME_REDACT_FAILED; success + redact_status=failed; pre-model guard drops resume (PRD F09, AC-09-27/32, AC-G-16/17)',
    );
    expect(spec).toMatch(/version: 2\.3\.14/);

    expect(spec).toContain(
      '2.3.3 2026-10-24: JobCard 增 redact_fail_reason（string，enum timeout|strong_rule_hit|model_error，可空，紧挨 redact_status，仅 failed 时有值）；POST /job-cards 达到 job_cards_max（默认 50）返回 409 LIMIT_EXCEEDED（details.key=job_cards，details.limit=job_cards_max），响应仍用 components.responses.Error。',
    );
    const jobCard = block('    JobCard:', 'x-phase2:');
    const statusAt = jobCard.indexOf('redact_status:');
    const reasonAt = jobCard.indexOf('redact_fail_reason:');
    expect(statusAt).toBeGreaterThan(-1);
    expect(reasonAt).toBeGreaterThan(statusAt);
    expect(jobCard.slice(statusAt, reasonAt)).not.toContain('self_intro');
    expect(jobCard.slice(reasonAt, reasonAt + 400)).toContain('strong_rule_hit');
    const createCard = block('  /job-cards:', '  /job-cards/{jobCardId}:');
    expect(createCard).toContain('LIMIT_EXCEEDED');
    expect(createCard).toContain('details.key=job_cards');
    expect(createCard).toContain('job_cards_max（默认 50）');
    expect(createCard).toContain('#/components/responses/Error');
    const codes = block('x-error-codes:', 'servers:');
    expect(codes).not.toContain('RESUME_REDACT_FAILED');
    const errorEnum = block('code:\n          type: string\n          enum:', 'message:');
    expect(errorEnum).not.toContain('RESUME_REDACT_FAILED');
    expect(block('UploadFile:', 'OrganizeResult:')).toContain('redact_status=failed');
    expect(block('/job-cards/{jobCardId}/breakdown:', '/job-cards/{jobCardId}/match:')).toContain(
      'redact_status=failed',
    );
  });

  it('生成的错误表、状态映射都不把 RESUME_REDACT_FAILED 当公开错误', () => {
    expect(ERROR_CODES).not.toContain('RESUME_REDACT_FAILED');
    expect(ERROR_STATUS).not.toHaveProperty('RESUME_REDACT_FAILED');
    expect(ERROR_TABLE.some((row) => (row.code as string) === 'RESUME_REDACT_FAILED')).toBe(false);
    expect(Object.values(ERROR_STATUS).filter((status) => status === 422)).toEqual([422, 422]);
    expect(ERROR_STATUS.SCANNED_PDF).toBe(422);
    expect(ERROR_STATUS.EXPORT_EMPTY).toBe(422);
    expect(ERROR_STATUS.VALIDATION_ERROR).toBe(400);
  });

  it('JobCard 只读 j14_free_pending 缺省 false，请求体不能写', () => {
    const jobCard = block('    JobCard:', 'x-phase2:');
    const fieldAt = jobCard.indexOf('j14_free_pending:');
    expect(fieldAt).toBeGreaterThan(jobCard.indexOf('j14_free_regen_used:'));
    const field = jobCard.slice(fieldAt, fieldAt + 500);
    expect(field).toContain('readOnly: true');
    expect(field).toContain('default: false');
    expect(block('    JobCardInput:', '    JobStepStatus:')).not.toContain('j14_free_pending');
    const schema = fs.readFileSync(
      path.resolve(__dirname, '../src/api/generated/schema.d.ts'),
      'utf8',
    );
    const at = schema.indexOf('readonly j14_free_pending: boolean;');
    expect(at).toBeGreaterThan(-1);
    expect(schema.slice(at - 200, at)).toContain('@default false');
  });
});
