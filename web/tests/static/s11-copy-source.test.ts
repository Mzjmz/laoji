/**
 * AC-G-12：S11 文案只能是附录 F 的 entry.embedding_pending / entry.embedding_failed。
 * 扫描 web/src 的字符串、无插值模板和 JSX 文本。旧句「索引中 · 约 1 分钟」以及
 * 脱离这两个 key 的附录 F 原句都报 file:line。注释和类型位置不算。
 */
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

type SourceFile = { path: string; text: string };
type Finding = { file: string; line: number; detail: string };

/** 附录 F 原句。只允许作为同名 key 的完整字面量值。 */
const S11_BY_KEY: Record<string, string> = {
  'entry.embedding_pending': '语义索引生成中，暂时只能被关键词搜到',
  'entry.embedding_failed': '语义索引失败，可关键词检索',
};
const SENTENCES = Object.values(S11_BY_KEY);
const LEGACY = '索引中';
const SOURCE_EXT = /\.(?:[cm]?tsx?|jsx?)$/;
const WEB = path.resolve(__dirname, '../..');

function lineOf(sf: ts.SourceFile, node: ts.Node): number {
  return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
}

function parse(file: string, text: string): ts.SourceFile {
  const kind = /\.(tsx|jsx)$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
}

function propName(name: ts.PropertyName): string | null {
  if (ts.isStringLiteral(name) || ts.isIdentifier(name) || ts.isNumericLiteral(name))
    return name.text;
  return null;
}

/** 完整字面量恰好等于该 key 的附录 F 原句时放行。 */
function isAllowedValue(node: ts.Node): boolean {
  if (!ts.isStringLiteral(node) && !ts.isNoSubstitutionTemplateLiteral(node)) return false;
  const parent = node.parent;
  if (!parent) return false;
  if (!ts.isPropertyAssignment(parent) && !ts.isPropertyDeclaration(parent)) return false;
  if (parent.initializer !== node) return false;
  const key = propName(parent.name);
  return key !== null && S11_BY_KEY[key] === node.text;
}

function chunks(node: ts.Node): string[] {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return [node.text];
  if (ts.isTemplateExpression(node))
    return [node.head.text, ...node.templateSpans.map((span) => span.literal.text)];
  if (ts.isJsxText(node)) return [node.text];
  return [];
}

function isS11Text(text: string): boolean {
  if (text.includes(LEGACY)) return true;
  return SENTENCES.some((sentence) => text.includes(sentence));
}

/** 纯函数：只看传入文本。 */
export function scanS11Copy(files: readonly SourceFile[]): Finding[] {
  const findings: Finding[] = [];
  for (const file of files) {
    const sf = parse(file.path, file.text);
    const visit = (node: ts.Node) => {
      const typed = node.parent && ts.isLiteralTypeNode(node.parent);
      if (!typed && !isAllowedValue(node)) {
        for (const raw of chunks(node)) {
          const detail = raw.replace(/\s+/g, ' ').trim();
          if (!detail || !isS11Text(detail)) continue;
          findings.push({ file: file.path, line: lineOf(sf, node), detail });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  findings.sort(
    (a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.detail.localeCompare(b.detail),
  );
  return findings;
}

export function formatFindings(findings: readonly Finding[]): string[] {
  return findings.map((hit) => `${hit.file}:${hit.line} ${hit.detail}`);
}

/** 只读 web/src。 */
export function loadSrc(srcDir = path.join(WEB, 'src')): SourceFile[] {
  const files: SourceFile[] = [];
  const walk = (abs: string) => {
    for (const ent of fs.readdirSync(abs, { withFileTypes: true })) {
      if (ent.name === 'node_modules' || ent.name === '.next') continue;
      const absChild = path.join(abs, ent.name);
      if (ent.isDirectory()) {
        walk(absChild);
        continue;
      }
      if (!ent.isFile() || !SOURCE_EXT.test(ent.name)) continue;
      files.push({
        path: path.relative(WEB, absChild).replaceAll('\\', '/'),
        text: fs.readFileSync(absChild, 'utf8'),
      });
    }
  };
  walk(srcDir);
  files.sort((a, b) => a.path.localeCompare(b.path));
  return files;
}

describe('AC-G-12 S11 文案只走 entry.embedding_*', () => {
  it('AC-G-12 旧句「索引中 · 约 1 分钟」和脱离 key 的附录 F 句报 file:line', () => {
    const text = [
      "export const pending = '索引中 · 约 1 分钟';",
      "export const failed = '语义索引失败，可关键词检索';",
      "export const wrong = { 'entry.limit': '语义索引生成中，暂时只能被关键词搜到' };",
      'export function Badge() {',
      '  return <span>已入库 · 索引中 · 约 1 分钟</span>;',
      '}',
    ].join('\n');
    expect(formatFindings(scanS11Copy([{ path: 'src/lib/knowledge/labels.tsx', text }]))).toEqual([
      'src/lib/knowledge/labels.tsx:1 索引中 · 约 1 分钟',
      'src/lib/knowledge/labels.tsx:2 语义索引失败，可关键词检索',
      'src/lib/knowledge/labels.tsx:3 语义索引生成中，暂时只能被关键词搜到',
      'src/lib/knowledge/labels.tsx:5 已入库 · 索引中 · 约 1 分钟',
    ]);
  });

  it('AC-G-12 注释和 entry.embedding_* 的附录 F 原文通过，t() 不算字面量', () => {
    const text = [
      '// 索引中 · 约 1 分钟',
      '/* 语义索引失败，可关键词检索 */',
      "import { t } from '@/lib/i18n';",
      'export const COPY = {',
      '  "entry.embedding_pending": "语义索引生成中，暂时只能被关键词搜到",',
      '  "entry.embedding_failed": `语义索引失败，可关键词检索`,',
      '};',
      "t('entry.embedding_pending');",
      't(`entry.embedding_failed`);',
      "const note = '唯一索引';",
      "type Legacy = '索引中';",
    ].join('\n');
    expect(scanS11Copy([{ path: 'src/lib/generated/error-map.ts', text }])).toEqual([]);
  });

  it('AC-G-12 web/src 的 S11 文案只走 entry.embedding_*', () => {
    const files = loadSrc();
    expect(files.length).toBeGreaterThan(10);
    expect(files.some((file) => file.path === 'src/lib/generated/error-map.ts')).toBe(true);
    const removed = ['index', 'Hint'].join('');
    expect(files.some((file) => file.text.includes(removed))).toBe(false);
    expect(formatFindings(scanS11Copy(files))).toEqual([]);
  });
});
