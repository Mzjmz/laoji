/** Q23-06：console.* / logger 参数无 phone、email、resume_text、jd_text、content、prompt 字段。运行时丢掉这些正文。 */
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import { isForbiddenLogField } from '@/server/http/log-redact';
import { errorResponse } from '@/server/http/respond';
import {
  InMemoryEventWriter,
  InMemoryLogWriter,
  PgEventWriter,
  PgLogWriter,
  type LlmCallLogRow,
} from '@/server/llm/log';
import { makeLogger, type LogFields } from '@/server/resume/safe-log';

const WEB = path.resolve(__dirname, '../..');
const PHONE = '13800138000';
const EMAIL = 'probe.user@fictional.test';
const RESUME = `简历正文${'甲'.repeat(70)}`;
const JD = `岗位职责${'乙'.repeat(70)}`;
const PACKED = `${PHONE} ${EMAIL} ${RESUME} ${JD}`;
const CONSOLE = new Set('log info warn error debug trace dir table assert'.split(' '));
const LEAK_KEYS = 'phone email resume_text jd_text content prompt'.split(' ');

type Hit = { file: string; line: number; field: string };

function unwrap(expr: ts.Expression): ts.Expression {
  return ts.isParenthesizedExpression(expr) ? unwrap(expr.expression) : expr;
}

function isLogCallee(expr: ts.Expression): boolean {
  const node = unwrap(expr);
  if (ts.isIdentifier(node)) return node.text === 'log' || node.text === 'logger';
  if (ts.isPropertyAccessExpression(node)) {
    const head = ts.isIdentifier(node.expression) ? node.expression.text : '';
    if (head === 'Math') return false;
    if (head === 'console') return CONSOLE.has(node.name.text);
    if (head === 'logger') return true;
    return node.name.text === 'log' || node.name.text === 'logger';
  }
  if (ts.isElementAccessExpression(node) && ts.isIdentifier(node.expression)) {
    return node.expression.text === 'console';
  }
  if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken
  ) {
    return isLogCallee(node.left) || isLogCallee(node.right);
  }
  return (
    ts.isConditionalExpression(node) && (isLogCallee(node.whenTrue) || isLogCallee(node.whenFalse))
  );
}

/** 只看传入文本。命中是日志参数里的敏感字段名。 */
export function scanLogCalls(file: string, text: string): Hit[] {
  const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  const hits: Hit[] = [];
  const add = (node: ts.Node, field: string) => {
    const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
    hits.push({ file, line, field });
  };
  const collect = (node: ts.Node) => {
    if (ts.isTypeNode(node)) return;
    if (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) {
      const name = node.name;
      const textName = ts.isIdentifier(name) || ts.isStringLiteral(name) ? name.text : '';
      if (textName && isForbiddenLogField(textName)) add(name, textName);
    }
    if (ts.isIdentifier(node) && isForbiddenLogField(node.text)) add(node, node.text);
    ts.forEachChild(node, collect);
  };
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && isLogCallee(node.expression)) node.arguments.forEach(collect);
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return hits;
}

function scanWebSrc(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name === 'node_modules' || ent.name === '.next') continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (/\.(?:ts|tsx)$/.test(ent.name)) {
        const rel = path.relative(WEB, full).replaceAll('\\', '/');
        for (const hit of scanLogCalls(rel, fs.readFileSync(full, 'utf8'))) {
          out.push(`${hit.file}:${hit.line}:${hit.field}`);
        }
      }
    }
  };
  walk(path.join(WEB, 'src'));
  return out.sort();
}

const baseRow = (): LlmCallLogRow => ({
  user_id: '11111111-1111-4111-8111-111111111111',
  job_card_id: '22222222-2222-4222-8222-222222222222',
  scene: 'job_match',
  step: 2,
  model: 'grok-4.3',
  reasoning: 'low',
  tokens_in: 1,
  tokens_cached: 0,
  tokens_out: 1,
  cost_usd: 0,
  latency_ms: 1,
  ok: true,
  counted: false,
  redacted_count: 0,
  attempt: 2,
  error: null,
});

function noProbe(text: string) {
  for (const probe of [PHONE, EMAIL, '简历正文', '岗位职责', '正文不该出现', '系统提示不该出现']) {
    expect(text).not.toContain(probe);
  }
}

function leakBag(): Record<string, unknown> {
  return {
    phone: PHONE,
    email: EMAIL,
    resume_text: RESUME,
    jd_text: JD,
    content: '正文不该出现',
    prompt: '系统提示不该出现',
    reason: PACKED,
  };
}

function captureSql() {
  const calls: { sql: string; params: unknown[] }[] = [];
  const query = async (sql: string, params: unknown[]) => {
    calls.push({ sql, params });
    return { rows: [] as Record<string, unknown>[] };
  };
  return { calls, query };
}

describe('log pii', () => {
  it('扫描器认得 phone、email、resume_text、jd_text、content、prompt 风格字段，放过 Math.log 和埋点', () => {
    const leak = `
      console.error({ phone: '1', email, resume_text, jd_text: 'j', content: 'c', prompt: 'p' });
      console['warn']({ mobile: '1', content_md: 'm', systemPrompt: 's' });
      deps.log('evt', { user_email: 'a@b.c', resumeText: 'r', jdText: 'j' });
      (deps.log ?? console.error)({ phone_number: '1' });
      logger({ prompt: 'hidden' });
    `;
    const fields = new Set(scanLogCalls('fixture.ts', leak).map((hit) => hit.field));
    const names = [
      ...LEAK_KEYS,
      'mobile',
      'content_md',
      'systemPrompt',
      'user_email',
      'resumeText',
    ];
    for (const name of [...names, 'jdText', 'phone_number'])
      expect(fields.has(name), name).toBe(true);
    const clean = `
      // console.error({ email: 'hidden@fictional.test', content: 'body' })
      const n = Math.log(2);
      track('login', { email: 'hidden@fictional.test', content: 'body', prompt: 'p' });
      console.error(JSON.stringify({ code: 'INTERNAL_ERROR', op: 'auth_deps', reason: 'ok' }));
      deps.log('resume_redact_ok', { user_id: 'u', redacted_count: n, ms: 1 });
      (deps.log ?? console.error)(JSON.stringify({ code: 'X', user_id: 'u', task_id: 't' }));
    `;
    expect(scanLogCalls('clean.ts', clean)).toEqual([]);
  });

  it('web/src 的 console 与 logger 调用没有 phone、email、resume_text、jd_text、content、prompt 字段', () => {
    expect(scanWebSrc()).toEqual([]);
  });

  it('safe-log 丢掉手机、邮箱、简历和 JD，短白名单行形状不变', () => {
    const lines: string[] = [];
    const log = makeLogger((line) => lines.push(line));
    log('resume_redact_ok', { user_id: 'u1', redacted_count: 2, ms: 10 });
    const leaky: LogFields = {
      user_id: '11111111-1111-4111-8111-111111111111',
      code: 'RESUME_REDACT_FAILED',
      reason: PACKED,
      task: 'BE-6',
    };
    Object.assign(leaky, leakBag());
    log('resume_redact_failed', leaky);
    log(`note ${EMAIL} ${RESUME}`, { task: 'BE-6', reason: 'strong_rule_hit' });
    const reason64 = 'r'.repeat(64);
    log('file_parse_failed', { reason: reason64, code: 'PARSE' });
    log('file_parse_failed', { reason: 'z'.repeat(65), code: 'LONG' });
    expect(lines.map((line) => JSON.parse(line))).toEqual([
      { event: 'resume_redact_ok', user_id: 'u1', redacted_count: 2, ms: 10 },
      {
        event: 'resume_redact_failed',
        user_id: '11111111-1111-4111-8111-111111111111',
        code: 'RESUME_REDACT_FAILED',
        task: 'BE-6',
      },
      { event: 'dropped', task: 'BE-6', reason: 'strong_rule_hit' },
      { event: 'file_parse_failed', reason: reason64, code: 'PARSE' },
      { event: 'file_parse_failed', code: 'LONG' },
    ]);
    noProbe(lines.join('\n'));
  });

  it('llm/log 调用行丢掉手机、邮箱、简历和 JD，列集合不变', async () => {
    const clean = baseRow();
    const dirty = Object.assign({ ...clean, error: PACKED }, leakBag()) as LlmCallLogRow;
    const mem = new InMemoryLogWriter();
    await mem.write(clean);
    await mem.write(dirty);
    expect(mem.rows[0]).toEqual(clean);
    expect(mem.rows[1]).toEqual({ ...clean, error: null });
    for (const key of LEAK_KEYS) expect(mem.rows[1]).not.toHaveProperty(key);
    const { calls, query } = captureSql();
    const pg = new PgLogWriter({ query });
    await pg.write(clean);
    await pg.write(dirty);
    expect(calls[0]!.sql).toBe(calls[1]!.sql);
    expect(calls[0]!.sql).toMatch(/job_card_id, attempt/);
    expect(calls[0]!.params.slice(0, 3)).toEqual([clean.user_id, clean.job_card_id, 2]);
    expect(calls[0]!.params).toHaveLength(16);
    expect(calls[1]!.params[15]).toBeNull();
    noProbe(JSON.stringify(calls));
  });

  it('llm/log 事件 props 丢掉手机、邮箱、简历和 JD，金额字段保留', async () => {
    const props = { spent_usd: 1.5, budget_usd: 15, day: '2026-10-28', ...leakBag() };
    const kept = { spent_usd: 1.5, budget_usd: 15, day: '2026-10-28' };
    const mem = new InMemoryEventWriter();
    await mem.write('llm_circuit_open', props);
    await mem.write(`circuit ${EMAIL}`, { spent_usd: 2 });
    expect(mem.rows).toEqual([
      { name: 'llm_circuit_open', props: kept },
      { name: 'dropped', props: { spent_usd: 2 } },
    ]);
    const { calls, query } = captureSql();
    await new PgEventWriter({ query }).write('llm_circuit_open', props);
    expect(calls[0]).toEqual({
      sql: 'insert into event (user_id, name, props) values (null, $1, $2::jsonb)',
      params: ['llm_circuit_open', JSON.stringify(kept)],
    });
    noProbe(JSON.stringify(calls));
  });

  it('respond 日志丢掉手机、邮箱和证件号，INTERNAL_ERROR 记下错误名且没有 error_message', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const leaked = errorResponse(new Error(PACKED), PHONE);
    expect(leaked.status).toBe(500);
    const body = (await leaked.json()) as { code: string; message: string };
    expect(body.code).toBe('INTERNAL_ERROR');
    expect(body.message).not.toContain(PHONE);
    expect(body.message).not.toContain('简历正文');
    const dumped = JSON.stringify(spy.mock.calls);
    expect(dumped).not.toContain(PHONE);
    expect(dumped).not.toContain(EMAIL);
    expect(dumped).toContain('INTERNAL_ERROR');
    expect(dumped).toContain('error_name');
    expect(dumped).not.toContain('error_message');
    spy.mockClear();
    errorResponse(new Error('secret stack'), 'rid-2');
    expect(spy.mock.calls).toEqual([
      [
        JSON.stringify({
          request_id: 'rid-2',
          code: 'INTERNAL_ERROR',
          error_name: 'Error',
        }),
      ],
    ]);
    spy.mockClear();
    errorResponse(Object.assign(new Error('db error 23505'), { code: 'IGNORED' }), 'rid-d');
    const hit = JSON.parse(String(spy.mock.calls[0]?.[0])) as Record<string, unknown>;
    expect(hit.db_code).toBe('23505');
    expect(JSON.stringify(hit)).not.toMatch(/error_code|IGNORED|db error/);
    spy.mockClear();
    errorResponse(Object.assign(new Error('nope'), { code: '23505' }), 'rid-e');
    expect(JSON.stringify(spy.mock.calls[0]?.[0])).not.toMatch(/db_code|error_code|23505/);
    spy.mockRestore();
  });
});
