import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

/**
 * AC-G-19：web/src 除 src/server 外，不直接读 system_config。
 * 只读磁盘。不扫描 supabase 主机、fetch 目标或 server-only 导入（Q7-08）。
 */
export type SourceFile = { path: string; text: string };
export type Finding = { file: string; line: number; detail: string };

const TABLE = 'system_config';
const SOURCE_EXT = /\.(?:[cm]?tsx?|jsx?|mjs|cjs|json)$/;
const SQL_READ = /\b(?:from|join)\s+system_config\b/;

function lineOf(sf: ts.SourceFile, node: ts.Node): number {
  return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
}

function isValueString(node: ts.Node): node is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral {
  if (!ts.isStringLiteral(node) && !ts.isNoSubstitutionTemplateLiteral(node)) return false;
  return !node.parent || !ts.isLiteralTypeNode(node.parent);
}

function isDirectRead(text: string): boolean {
  return text === TABLE || SQL_READ.test(text);
}

function parse(file: string, text: string): ts.SourceFile {
  const kind =
    file.endsWith('.tsx') || file.endsWith('.jsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
}

function jsonFindings(file: string, text: string): Finding[] {
  const out: Finding[] = [];
  const quoted = /"system_config"/g;
  for (const match of text.matchAll(quoted)) {
    if (match.index === undefined) continue;
    out.push({
      file,
      line: text.slice(0, match.index).split('\n').length,
      detail: 'direct system_config read',
    });
  }
  const lines = text.split('\n');
  lines.forEach((line, index) => {
    if (!SQL_READ.test(line) || line.includes('"system_config"')) return;
    out.push({ file, line: index + 1, detail: 'direct system_config read' });
  });
  return out;
}

/** 纯函数：只看传入文本，不读盘。 */
export function scanSystemConfigReads(files: readonly SourceFile[]): Finding[] {
  const out: Finding[] = [];
  for (const file of files) {
    if (file.path.replaceAll('\\', '/').endsWith('.json')) {
      out.push(...jsonFindings(file.path, file.text));
      continue;
    }
    const sf = parse(file.path, file.text);
    const visit = (node: ts.Node) => {
      if (isValueString(node) && isDirectRead(node.text)) {
        out.push({
          file: file.path,
          line: lineOf(sf, node),
          detail: 'direct system_config read',
        });
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  out.sort(
    (a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.detail.localeCompare(b.detail),
  );
  return out;
}

export function formatFindings(findings: readonly Finding[]): string[] {
  return findings.map((hit) => `${hit.file}:${hit.line} ${hit.detail}`);
}

/** 只读：readdir + readFile。跳过 src/server。 */
export function loadClientSources(srcDir = path.resolve(__dirname, '../../src')): SourceFile[] {
  const files: SourceFile[] = [];
  const walk = (abs: string, rel: string) => {
    for (const ent of fs.readdirSync(abs, { withFileTypes: true })) {
      const child = `${rel}/${ent.name}`;
      const absChild = path.join(abs, ent.name);
      if (ent.isDirectory()) {
        if (child === 'src/server') continue;
        walk(absChild, child);
        continue;
      }
      if (!ent.isFile() || !SOURCE_EXT.test(ent.name)) continue;
      files.push({ path: child, text: fs.readFileSync(absChild, 'utf8') });
    }
  };
  walk(srcDir, 'src');
  return files;
}

describe('AC-G-19 前端不直读 system_config', () => {
  it('AC-G-19 夹具：.from / SQL / 表名字面量报 file:line', () => {
    const text = [
      'export const ok = db.from("public_config");',
      'db.from(\'system_config\').select("value");',
      'db.from("system_config");',
      'db.from(`system_config`);',
      "const sql = 'select value from system_config where key = $1';",
      "const name = 'system_config';",
    ].join('\n');
    expect(formatFindings(scanSystemConfigReads([{ path: 'src/lib/bad.ts', text }]))).toEqual([
      'src/lib/bad.ts:2 direct system_config read',
      'src/lib/bad.ts:3 direct system_config read',
      'src/lib/bad.ts:4 direct system_config read',
      'src/lib/bad.ts:5 direct system_config read',
      'src/lib/bad.ts:6 direct system_config read',
    ]);
  });

  it('AC-G-19 夹具：注释、说明文字、public_config 和更长标识不是直读', () => {
    const text = [
      '// system_config stays on the server',
      '/* join system_config */',
      'export const pub = db.from("public_config");',
      'const note = "不暴露 system_config / 限额 / 预算";',
      'const other = "system_config_extra";',
      'type Table = "system_config";',
    ].join('\n');
    expect(scanSystemConfigReads([{ path: 'src/lib/ok.ts', text }])).toEqual([]);
    expect(
      formatFindings(
        scanSystemConfigReads([
          { path: 'src/shared/cfg.json', text: '{\n  "table": "system_config"\n}\n' },
        ]),
      ),
    ).toEqual(['src/shared/cfg.json:2 direct system_config read']);
  });

  it('AC-G-19 web/src 除 src/server 外没有直接的 system_config 读取', () => {
    const files = loadClientSources();
    expect(files.length).toBeGreaterThan(10);
    expect(files.some((file) => file.path.startsWith('src/lib/'))).toBe(true);
    expect(
      files.some((file) => file.path === 'src/server' || file.path.startsWith('src/server/')),
    ).toBe(false);
    expect(formatFindings(scanSystemConfigReads(files))).toEqual([]);
  });
});
