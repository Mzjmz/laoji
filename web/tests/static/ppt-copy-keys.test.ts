/**
 * AC-G-13 / 附录 F：扫描 src/components/ppt 与 src/lib/ppt 里的 t(...) key。
 * 每个 key 必须同时在 PRD 附录 F 和 i18n（COPY）。未知 key 失败。
 * category.name_exists 与 entry.limit 禁止，即使它们出现在 i18n。
 * 目录不存在则跳过该目录，扫描结果为空也通过。
 * 附录 F 名单按 PRD v2.7 文案表写死，不从 error-map 反推。
 */
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { COPY } from '@/lib/generated/error-map';

type SourceFile = { path: string; text: string };
type Reason = 'unknown' | 'banned';
type Finding = { file: string; line: number; reason: Reason; key: string };
type Catalog = { appendix: ReadonlySet<string>; i18n: ReadonlySet<string> };
type Root = { abs: string; rel: string };
type LoadResult = { files: SourceFile[]; missing: string[] };
type Callees = { names: Set<string>; namespaces: Set<string> };

/** PRD《当前版》附录 F 文案表的 key，按表中顺序。 */
const APPENDIX_F_KEYS = [
  'auth.terms_required',
  'auth.email_invalid',
  'auth.not_invited',
  'auth.send_failed',
  'auth.rate_limited',
  'auth.code_wrong',
  'auth.code_expired',
  'auth.wechat_soon',
  'onboarding.need_role',
  'space.name_exists',
  'space.limit',
  'upload.too_large',
  'upload.scanned_pdf',
  'upload.bad_type',
  'organize.timeout',
  'entry.leave_unsaved',
  'search.degraded',
  'search.empty',
  'qa.no_kb',
  'qa.non_kb_tag',
  'qa.interrupted',
  'ai.disclaimer',
  'quota.warn80',
  'quota.exhausted',
  'ai.circuit_open',
  'prep.no_card',
  'prep.jd_too_short',
  'prep.generating',
  'prep.failed',
  'prep.circuit_open',
  'prep.too_fast',
  'prep.self_intro_limit',
  'prep.match_high',
  'prep.coming_soon',
  'prep.retry_limit_card',
  'prep.retry_limit_user',
  'prep.resume_pending',
  'prep.job_cards_full',
  'prep.upload_hint',
  'prep.step_failed',
  'prep.match_low_conf',
  'prep.cross_border',
  'prep.resume_redact_failed',
  'prep.delete_card_confirm',
  'prep.card_deleted',
  'prep.resume_parse_failed',
  'prep.resume_delete_confirm',
  'prep.evidence_jd',
  'prep.match_no_resume',
  'prep.upload_resume_cta',
  'prep.match_guide',
  'prep.q_generic',
  'prep.no_evidence',
  'ppt.pages_range',
  'ppt.stale',
  'ppt.failed',
  'ppt.link_limit',
  'prep.resume_updated',
  'prep.resume_updated_free',
  'prep.retry_expired',
  'prep.regenerate_confirm',
  'prep.task_in_progress',
  'ppt.link_expired',
  'ppt.file_deleted',
  'export.empty',
  'export.link_expired',
  'profile.avatar_too_large',
  'profile.nickname_too_long',
  'reading.kb_dup',
  'common.loading',
  'common.load_failed',
  'common.error',
  'ppt.outline_generating',
  'reading.kb_saved',
] as const;

const BANNED = new Set(['category.name_exists', 'entry.limit']);
const APPENDIX_F = new Set<string>(APPENDIX_F_KEYS);
const SOURCE_EXT = /\.(?:[cm]?tsx?|jsx?)$/;
const NON_LITERAL = '<non-literal>';
const WEB = path.resolve(__dirname, '../..');
const PPT_ROOTS: Root[] = [
  { abs: path.join(WEB, 'src/components/ppt'), rel: 'src/components/ppt' },
  { abs: path.join(WEB, 'src/lib/ppt'), rel: 'src/lib/ppt' },
];

const REAL_CATALOG: Catalog = {
  appendix: APPENDIX_F,
  i18n: new Set(Object.keys(COPY)),
};

function isI18nModule(spec: string): boolean {
  return (
    spec === '@/lib/i18n' ||
    spec.endsWith('/i18n') ||
    spec.endsWith('/i18n.ts') ||
    spec.endsWith('/i18n.tsx')
  );
}

function lineOf(sf: ts.SourceFile, node: ts.Node): number {
  return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
}

function parse(file: string, text: string): ts.SourceFile {
  const kind = /\.(tsx|jsx)$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
}

/** 去掉括号、as、satisfies，只留下无插值的字符串。其它参数视为未知 key。 */
function staticString(node: ts.Expression): string | null {
  let current = node;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current)
  ) {
    current = current.expression;
  }
  if (ts.isStringLiteral(current) || ts.isNoSubstitutionTemplateLiteral(current))
    return current.text;
  return null;
}

function calleesOf(sf: ts.SourceFile): Callees {
  const names = new Set<string>(['t']);
  const namespaces = new Set<string>();
  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    if (!isI18nModule(stmt.moduleSpecifier.text) || !stmt.importClause?.namedBindings) continue;
    const named = stmt.importClause.namedBindings;
    if (ts.isNamespaceImport(named)) namespaces.add(named.name.text);
    if (!ts.isNamedImports(named)) continue;
    for (const el of named.elements) {
      const imported = el.propertyName?.text ?? el.name.text;
      if (imported === 't') names.add(el.name.text);
    }
  }
  return { names, namespaces };
}

function isCopyCall(expr: ts.Expression, callees: Callees): boolean {
  if (ts.isIdentifier(expr)) return callees.names.has(expr.text);
  return (
    ts.isPropertyAccessExpression(expr) &&
    expr.name.text === 't' &&
    ts.isIdentifier(expr.expression) &&
    callees.namespaces.has(expr.expression.text)
  );
}

function problemOf(key: string, catalog: Catalog): Reason | null {
  if (BANNED.has(key)) return 'banned';
  if (!catalog.appendix.has(key) || !catalog.i18n.has(key)) return 'unknown';
  return null;
}

/** 纯函数：只看传入文本。非字面量的 t() 参数记为未知 key。 */
export function scanPptCopyKeys(
  files: readonly SourceFile[],
  catalog: Catalog = REAL_CATALOG,
): Finding[] {
  const findings: Finding[] = [];
  for (const file of files) {
    const sf = parse(file.path, file.text);
    const callees = calleesOf(sf);
    const visit = (node: ts.Node) => {
      if (
        ts.isCallExpression(node) &&
        isCopyCall(node.expression, callees) &&
        node.arguments.length > 0
      ) {
        const raw = staticString(node.arguments[0]);
        const key = raw ?? NON_LITERAL;
        const reason = problemOf(key, catalog);
        if (reason) findings.push({ file: file.path, line: lineOf(sf, node), reason, key });
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  findings.sort(
    (a, b) =>
      a.file.localeCompare(b.file) ||
      a.line - b.line ||
      a.reason.localeCompare(b.reason) ||
      a.key.localeCompare(b.key),
  );
  return findings;
}

export function formatFindings(findings: readonly Finding[]): string[] {
  return findings.map((hit) => `${hit.file}:${hit.line} ${hit.reason} ${hit.key}`);
}

/** 目录不存在则记入 missing 并跳过，不抛错。 */
export function loadPptCopySources(roots: readonly Root[]): LoadResult {
  const files: SourceFile[] = [];
  const missing: string[] = [];
  const walk = (abs: string, rel: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(abs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.name === 'node_modules') continue;
      const absChild = path.join(abs, ent.name);
      const relChild = `${rel}/${ent.name}`;
      if (ent.isDirectory()) {
        walk(absChild, relChild);
        continue;
      }
      if (!ent.isFile() || !SOURCE_EXT.test(ent.name)) continue;
      files.push({ path: relChild.replaceAll('\\', '/'), text: fs.readFileSync(absChild, 'utf8') });
    }
  };
  for (const root of roots) {
    if (!fs.existsSync(root.abs) || !fs.statSync(root.abs).isDirectory()) {
      missing.push(root.rel);
      continue;
    }
    walk(root.abs, root.rel);
  }
  files.sort((a, b) => a.path.localeCompare(b.path));
  return { files, missing };
}

describe('AC-G-13 附录 F：PPT 目录的 t() key', () => {
  it('AC-G-13 附录 F：未知 t() key 失败，注释和普通字符串不算', () => {
    const text = [
      "import { t } from '@/lib/i18n';",
      "export const ok = t('ppt.link_limit');",
      "export const missing = t('ppt.not_in_appendix');",
      "export const onlyI18n = t('common.too_long');",
      'export const built = t(`ppt.${name}`);',
      "// t('ppt.not_in_appendix')",
      "const note = 'common.too_long';",
    ].join('\n');
    expect(formatFindings(scanPptCopyKeys([{ path: 'src/components/ppt/Bad.tsx', text }]))).toEqual(
      [
        'src/components/ppt/Bad.tsx:3 unknown ppt.not_in_appendix',
        'src/components/ppt/Bad.tsx:4 unknown common.too_long',
        `src/components/ppt/Bad.tsx:5 unknown ${NON_LITERAL}`,
      ],
    );
  });

  it('AC-G-13 附录 F：key 必须同时在附录 F 和 i18n，禁止的 key 即使写进两边也失败', () => {
    const catalog: Catalog = {
      appendix: new Set(['ppt.link_limit', 'ppt.only_appendix', 'category.name_exists']),
      i18n: new Set(['ppt.link_limit', 'common.too_long', 'category.name_exists']),
    };
    const text = [
      "import { t as tr } from '@/lib/i18n';",
      "tr('ppt.link_limit');",
      "tr('ppt.only_appendix');",
      "tr('common.too_long');",
      "tr('entry.limit');",
      "i18n.t('category.name_exists');",
    ].join('\n');
    const withNs = `import * as i18n from '@/lib/i18n';\n${text}`;
    expect(
      formatFindings(scanPptCopyKeys([{ path: 'src/lib/ppt/side.ts', text: withNs }], catalog)),
    ).toEqual([
      'src/lib/ppt/side.ts:4 unknown ppt.only_appendix',
      'src/lib/ppt/side.ts:5 unknown common.too_long',
      'src/lib/ppt/side.ts:6 banned entry.limit',
      'src/lib/ppt/side.ts:7 banned category.name_exists',
    ]);
  });

  it('AC-G-13 附录 F：字面量、无插值模板和 as 形式的附录 F key 通过，包括 ppt.link_limit', () => {
    const text = [
      "import { t } from '@/lib/i18n';",
      "t('ppt.pages_range');",
      't(`ppt.stale`);',
      "t('ppt.failed' as const);",
      "t('ppt.link_limit', { n: 1 });",
      "t('ppt.link_expired' satisfies 'ppt.link_expired');",
      "t('ppt.file_deleted');",
      't();',
    ].join('\n');
    expect(scanPptCopyKeys([{ path: 'src/components/ppt/Ok.tsx', text }])).toEqual([]);
    expect(APPENDIX_F.has('ppt.link_limit')).toBe(true);
    expect(COPY['ppt.link_limit'].length).toBeGreaterThan(0);
    for (const key of APPENDIX_F_KEYS) expect(key in COPY, key).toBe(true);
    expect(APPENDIX_F.has('category.name_exists')).toBe(false);
    expect(APPENDIX_F.has('entry.limit')).toBe(false);
  });

  it('AC-G-13 附录 F：目录缺失时跳过并通过', () => {
    const loaded = loadPptCopySources([
      { abs: path.join(WEB, 'src/components/ppt-missing-q12s-10'), rel: 'src/components/ppt' },
      { abs: path.join(WEB, 'src/lib/ppt-missing-q12s-10'), rel: 'src/lib/ppt' },
    ]);
    expect(loaded.missing).toEqual(['src/components/ppt', 'src/lib/ppt']);
    expect(loaded.files).toEqual([]);
    expect(scanPptCopyKeys(loaded.files)).toEqual([]);
  });

  it('AC-G-13 附录 F：扫描 src/components/ppt 与 src/lib/ppt，每个 t() key 都在附录 F 和 i18n', () => {
    const loaded = loadPptCopySources(PPT_ROOTS);
    if (loaded.missing.length === PPT_ROOTS.length) {
      expect(scanPptCopyKeys(loaded.files)).toEqual([]);
      return;
    }
    expect(loaded.files.length).toBeGreaterThan(0);
    expect(formatFindings(scanPptCopyKeys(loaded.files))).toEqual([]);
  });
});
