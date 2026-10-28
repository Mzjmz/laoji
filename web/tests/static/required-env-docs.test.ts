/**
 * Q35-04：required-env.ts 里出现的全大写环境变量名，必须在 docs/ops 的某个 markdown 里出现。
 * 字符串字面量算。注释里的同形名字也算。本文件声明的常量名（如 REQUIRED_ENV_NAMES）不算。
 * 只读磁盘。不发网络请求。
 */
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

export type OpsDoc = { path: string; text: string };

/** 至少含一个下划线，避免把注释里的 API 这类缩写当成变量名。 */
const ENV_NAME = /^[A-Z][A-Z0-9]*_[A-Z0-9_]*$/;
const ENV_TOKEN = /\b[A-Z][A-Z0-9]*_[A-Z0-9_]*\b/g;
const COMMENT = /\/\*[\s\S]*?\*\/|\/\/[^\n]*/g;

const WEB = path.resolve(__dirname, '../..');
const REPO = path.resolve(WEB, '..');
const REQUIRED_ENV = path.join(WEB, 'src/server/config/required-env.ts');
const OPS_DIR = path.join(REPO, 'docs/ops');

function bindingName(node: ts.Node): string {
  if (
    (ts.isVariableDeclaration(node) ||
      ts.isFunctionDeclaration(node) ||
      ts.isClassDeclaration(node) ||
      ts.isTypeAliasDeclaration(node) ||
      ts.isInterfaceDeclaration(node) ||
      ts.isEnumDeclaration(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isBindingElement(node) ||
      ts.isImportSpecifier(node)) &&
    node.name &&
    ts.isIdentifier(node.name)
  ) {
    return node.name.text;
  }
  return '';
}

function maskLiterals(sf: ts.SourceFile): string {
  const chars = sf.getFullText().split('');
  const visit = (node: ts.Node) => {
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateExpression(node)
    ) {
      const start = node.getStart(sf);
      const end = node.getEnd();
      for (let i = start; i < end; i += 1) chars[i] = ' ';
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return chars.join('');
}

/** 纯函数：只看传入源码。 */
export function envNamesInRequiredEnv(source: string): string[] {
  const sf = ts.createSourceFile(
    'required-env.ts',
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const names = new Set<string>();
  const bindings = new Set<string>();
  const visit = (node: ts.Node) => {
    const binding = bindingName(node);
    if (ENV_NAME.test(binding)) bindings.add(binding);
    if (
      (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
      ENV_NAME.test(node.text)
    ) {
      names.add(node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  for (const block of maskLiterals(sf).matchAll(COMMENT)) {
    for (const token of block[0].matchAll(ENV_TOKEN)) {
      const name = token[0];
      if (name && !bindings.has(name)) names.add(name);
    }
  }
  return [...names].sort();
}

/** 名字在任意一份文档正文里出现即可。缺的按名字排序返回。 */
export function missingEnvNames(names: readonly string[], docs: readonly OpsDoc[]): string[] {
  return names.filter((name) => !docs.some((doc) => doc.text.includes(name))).sort();
}

/** 只读 docs/ops 下的 markdown。path 相对仓库根，用正斜杠。 */
export function loadOpsDocs(opsDir = OPS_DIR): OpsDoc[] {
  const docs: OpsDoc[] = [];
  const walk = (dir: string) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(abs);
        continue;
      }
      if (!ent.name.endsWith('.md')) continue;
      docs.push({
        path: path.relative(REPO, abs).replaceAll('\\', '/'),
        text: fs.readFileSync(abs, 'utf8'),
      });
    }
  };
  walk(opsDir);
  docs.sort((a, b) => a.path.localeCompare(b.path));
  return docs;
}

describe('Q35-04 required-env names are documented under docs/ops', () => {
  it('parses string literals and comments, and skips local constants', () => {
    const source = [
      'const REQUIRED_ENV_NAMES = ["SUPABASE_URL"] as const;',
      'const FORBIDDEN_PREFIX = "Forbidden in production: ";',
      '// xai 的 XAI_API_KEY 仍检查。APP_ENV 与 VERCEL_ENV 见下。',
      '/** 非空 LLM_BRIDGE_URL。 */',
      "const llm = env['LLM_PROVIDER'];",
      'export const PROVIDER_API_KEY = { openai: "OPENAI_API_KEY" };',
    ].join('\n');
    expect(envNamesInRequiredEnv(source)).toEqual([
      'APP_ENV',
      'LLM_BRIDGE_URL',
      'LLM_PROVIDER',
      'OPENAI_API_KEY',
      'SUPABASE_URL',
      'VERCEL_ENV',
      'XAI_API_KEY',
    ]);
  });

  it('every env name in required-env.ts appears in some docs/ops markdown', () => {
    const names = envNamesInRequiredEnv(fs.readFileSync(REQUIRED_ENV, 'utf8'));
    expect(names).toEqual(
      expect.arrayContaining([
        'APP_ENV',
        'AUTH_USE_SUPABASE_OTP',
        'CRON_SECRET',
        'DEEPSEEK_API_KEY',
        'EMBEDDING_PROVIDER',
        'LLM_BRIDGE_URL',
        'LLM_MODE',
        'LLM_PROVIDER',
        'OPENAI_API_KEY',
        'PPT_DOWNLOAD_SIGN_SECRET',
        'PPT_REPO',
        'PREP_REPO',
        'SUPABASE_ANON_KEY',
        'SUPABASE_SERVICE_ROLE_KEY',
        'SUPABASE_URL',
        'VERCEL_ENV',
        'XAI_API_KEY',
      ]),
    );
    expect(names).not.toContain('REQUIRED_ENV_NAMES');
    expect(names).not.toContain('FORBIDDEN_LLM_PROVIDERS');
    expect(names).not.toContain('PROVIDER_API_KEY');
    expect(missingEnvNames(names, loadOpsDocs())).toEqual([]);
  });

  it('removing LLM_PROVIDER from 环境配置.md fails the check', () => {
    const names = envNamesInRequiredEnv(fs.readFileSync(REQUIRED_ENV, 'utf8'));
    expect(names).toContain('LLM_PROVIDER');
    const docs = loadOpsDocs();
    expect(missingEnvNames(names, docs)).toEqual([]);
    const stripped = docs.map((doc) =>
      doc.path === 'docs/ops/环境配置.md'
        ? { ...doc, text: doc.text.replaceAll('LLM_PROVIDER', '') }
        : doc,
    );
    expect(missingEnvNames(['LLM_PROVIDER'], stripped)).toEqual(['LLM_PROVIDER']);
  });
});
