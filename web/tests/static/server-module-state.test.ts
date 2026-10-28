/**
 * Q28-03：src/server 不得新增模块级可变状态。
 * 扫描模块顶层的 new Map、new Set，以及 let（含 let x = [] 与 let x: T = ...）。
 * 函数、方法、类静态块和类实例字段不算。只读常量 Set 合成一条。
 * 白名单是第 28 批第一节「判定可留在内存」「已被任务覆盖」，以及仍在模块顶层的「本批新发现」。
 * 每项有理由和任务号。切换 PR 删自己的那一项，并把上限改小。HitWindow（#499）与重试日计数（#486）已不在模块顶层。
 */
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

export type SourceText = { path: string; text: string };

export type ModuleFinding = {
  file: string;
  line: number;
  name: string;
  kind: 'map' | 'set' | 'let' | 'array';
  keyword: 'let' | 'const' | 'var' | 'static';
  mutated: boolean;
};

export type ModuleAllow =
  | { kind: 'binding'; file: string; name: string; reason: string; taskId: string }
  | { kind: 'readonly-set'; reason: string; taskId: string };

/** file|name|taskId|reason。`*|*` 是只读常量 Set 这一类。 */
const ALLOWLIST_LINES = [
  'http/rate-limit.ts|windows|keep|非生产且缺 service key 时回落到内存；生产走 rate_limit_hit',
  'kb/repo/supabase/base.ts|configCache|keep|public_config 的 TTL 缓存，丢了会重新读',
  'kb/repo/supabase/base.ts|configInflight|keep|配置并发回源合并，丢了会重新读',
  'llm/config.ts|cacheInvalidators|keep|配置缓存的失效回调，丢了会重新读',
  'llm/instance.ts|singleton|keep|LLM 网关单例，丢了会重建',
  'db/supabase.ts|service|keep|service_role 客户端单例，丢了会重建',
  'db/supabase.ts|injected|keep|RPC 客户端测试注入，生产路径上为 null',
  'auth/deps.ts|cached|keep|默认认证依赖缓存，丢了会重建',
  'auth/deps.ts|current|keep|setAuthDeps 测试注入，生产路径上为 null',
  'export/runtime.ts|override|keep|导出端口测试注入，生产路径上为 null',
  'resume/deps.ts|injected|keep|简历流水线测试注入，生产路径上为 null',
  'profile/avatar.ts|current|keep|头像存储测试注入，生产路径上为 null',
  'profile/avatar.ts|recordsCurrent|keep|头像记录测试注入，生产路径上为 null',
  'cron/daily.ts|injected|keep|每日清理测试注入，生产路径上为 null',
  'health.ts|probeOverride|keep|健康检查探针测试注入，生产路径上为 null',
  'health.ts|connectOverride|keep|健康检查连接测试注入，生产路径上为 null',
  'kb/context.ts|current|keep|请求依赖测试注入，生产路径上为 null',
  'kb/context.ts|factory|keep|默认依赖工厂，不保存业务数据',
  'prep/deps.ts|injected|keep|岗位解析依赖测试注入，生产路径上为 null',
  'ppt/storage.ts|injected|keep|PPT 存储测试注入，生产路径上为 null',
  'ppt/download.ts|injectedClient|keep|下载签名客户端测试注入，生产路径上为 null',
  'ppt/outline-service.ts|injected|keep|大纲仓库测试注入，生产路径上为 null',
  'prep/flags.ts|questionsOp|keep|押题生成注册点，未注册时为 null',
  'prep/match.ts|runMatch|keep|匹配执行测试注入，生产路径上为 null',
  'prep/breakdown.ts|readFlags|keep|受理开关测试注入，生产路径上为 null',
  'prep/breakdown.ts|readCircuit|keep|熔断配置测试注入，生产路径上为 null',
  'ppt/render.ts|shapeId|keep|pptx 形状自增 id，跨请求只变大、不重复',
  'prep/questions-service.ts|cards|keep|押题仓库测试注入，生产为 null 时走 prepCardDb',
  '*|*|keep|各处常量 Set（白名单、错误码、类型集合），只读',
  'prep/cards.ts|current|Q27-06|PrepCardDb 单例，实例上有 rows、files、meta、jobprepHolds。Q27-10 同删',
  'prep/breakdown.ts|cards|Q27-08|解析链进程内岗位卡仓库',
  'prep/match-service.ts|cards|Q27-08|pipeline 的 cards() 写入的匹配链仓库',
  'ppt/projects.ts|current|Q27-03|PptDb 单例，实例上有 project、status、bytes。Q28-06 同删',
  'ppt/download.ts|current|Q27-02|PptDownloadDb 下载计数单例。批次表还标了 Q28-07',
  'prep/pipeline.ts|book|Q28-07|MemoryPrepReservationRepo 单例。Q28-04 做仓储，接线时删',
  'prep/reservation.ts|byCard|Q28-07|jobprep 预留账本',
  'prep/reservation.ts|tails|Q28-07|同卡预留串行队列',
  'prep/reservation.ts|discarded|Q28-07|迟到结果丢弃集合',
  'prep/breakdown.ts|holds|Q28-07|解析步骤的 settle 与 release',
  'prep/retry.ts|reservations|Q28-07|重试账本的进程缓存',
  'prep/retry.ts|inflight|Q28-07|同卡重试在途互斥',
  'prep/match-service.ts|redactOf|Q28-10|卡级脱敏状态',
  'prep/match.ts|pendingMatches|Q28-10|脱敏未完成时挂起的匹配',
  'testConfig/store.ts|activeStore|Q28-02|测试钩子配置的进程内 store',
];

/** 当前条数。删除白名单项时把这个数改小，不许改大。 */
export const MAX_SERVER_MODULE_ALLOWLIST = 44;

export const SERVER_MODULE_ALLOWLIST: readonly ModuleAllow[] = parseAllowlist(ALLOWLIST_LINES);

const TASK_ID = /^(?:keep|Q\d{2}-\d{2})$/;
const SOURCE_EXT = /\.(?:[cm]?tsx?)$/;

function parseAllowlist(lines: readonly string[]): ModuleAllow[] {
  return lines.map((line) => {
    const parts = line.split('|');
    if (parts.length !== 4) throw new Error(`bad allowlist row: ${line}`);
    const [file, name, taskId, reason] = parts;
    if (!file || !name || !taskId || !reason) throw new Error(`bad allowlist row: ${line}`);
    if (file === '*' && name === '*') return { kind: 'readonly-set', taskId, reason };
    return { kind: 'binding', file: `src/server/${file}`, name, taskId, reason };
  });
}

function lineOf(sf: ts.SourceFile, node: ts.Node): number {
  return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
}

function keywordOf(decl: ts.VariableDeclaration): 'let' | 'const' | 'var' {
  const list = decl.parent;
  if (!ts.isVariableDeclarationList(list)) return 'var';
  if (list.flags & ts.NodeFlags.Let) return 'let';
  if (list.flags & ts.NodeFlags.Const) return 'const';
  return 'var';
}

function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
  const mods = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined;
  return mods?.some((mod) => mod.kind === kind) ?? false;
}

function bindingOf(node: ts.Node): ts.VariableDeclaration | ts.PropertyDeclaration | null {
  let current: ts.Node = node;
  while (!ts.isSourceFile(current)) {
    if (ts.isVariableDeclaration(current) || ts.isPropertyDeclaration(current)) return current;
    if (ts.isFunctionLike(current) || ts.isClassStaticBlockDeclaration(current)) return null;
    current = current.parent;
  }
  return null;
}

function isMutated(sf: ts.SourceFile, name: string): boolean {
  let found = false;
  const visit = (node: ts.Node) => {
    if (found) return;
    if (
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === name &&
      (node.name.text === 'add' ||
        node.name.text === 'delete' ||
        node.name.text === 'clear' ||
        node.name.text === 'set')
    ) {
      found = true;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

/** 纯函数：只看传入文本。 */
export function scanModuleState(files: readonly SourceText[]): ModuleFinding[] {
  const out: ModuleFinding[] = [];
  for (const file of files) {
    const sf = ts.createSourceFile(
      file.path,
      file.text,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS,
    );
    const covered = new Set<number>();
    const visit = (node: ts.Node, frame: { fn: boolean; field: boolean }) => {
      const callee =
        !frame.fn &&
        !frame.field &&
        ts.isNewExpression(node) &&
        ts.isIdentifier(node.expression) &&
        (node.expression.text === 'Map' || node.expression.text === 'Set')
          ? node.expression.text
          : '';
      if (callee === 'Map' || callee === 'Set') {
        const owner = bindingOf(node);
        const kind = callee === 'Map' ? 'map' : 'set';
        if (owner && ts.isVariableDeclaration(owner) && ts.isIdentifier(owner.name)) {
          if (!covered.has(owner.getStart(sf))) {
            covered.add(owner.getStart(sf));
            out.push({
              file: file.path,
              line: lineOf(sf, owner),
              name: owner.name.text,
              kind,
              keyword: keywordOf(owner),
              mutated: kind === 'set' && isMutated(sf, owner.name.text),
            });
          }
        } else if (owner && ts.isPropertyDeclaration(owner) && ts.isIdentifier(owner.name)) {
          out.push({
            file: file.path,
            line: lineOf(sf, owner),
            name: owner.name.text,
            kind,
            keyword: 'static',
            mutated: kind === 'set' && isMutated(sf, owner.name.text),
          });
        } else if (!owner) {
          out.push({
            file: file.path,
            line: lineOf(sf, node),
            name: `new ${callee}`,
            kind,
            keyword: 'var',
            mutated: false,
          });
        }
      }
      const next = {
        fn: frame.fn || ts.isFunctionLike(node) || ts.isClassStaticBlockDeclaration(node),
        field:
          frame.field ||
          (ts.isPropertyDeclaration(node) && !hasModifier(node, ts.SyntaxKind.StaticKeyword)),
      };
      ts.forEachChild(node, (child) => visit(child, next));
    };
    visit(sf, { fn: false, field: false });
    for (const stmt of sf.statements) {
      if (!ts.isVariableStatement(stmt) || hasModifier(stmt, ts.SyntaxKind.DeclareKeyword))
        continue;
      for (const decl of stmt.declarationList.declarations) {
        if (covered.has(decl.getStart(sf)) || keywordOf(decl) !== 'let') continue;
        const init = decl.initializer;
        out.push({
          file: file.path,
          line: lineOf(sf, decl),
          name: ts.isIdentifier(decl.name) ? decl.name.text : decl.name.getText(sf),
          kind: init && ts.isArrayLiteralExpression(init) ? 'array' : 'let',
          keyword: 'let',
          mutated: false,
        });
      }
    }
  }
  out.sort(
    (a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.name.localeCompare(b.name),
  );
  return out;
}

function allowKey(file: string, name: string): string {
  return `${file}\0${name}`;
}

function indexAllowlist(allowlist: readonly ModuleAllow[]): {
  bindings: Map<string, ModuleAllow & { kind: 'binding' }>;
  readonlySet: (ModuleAllow & { kind: 'readonly-set' }) | null;
} {
  const bindings = new Map<string, ModuleAllow & { kind: 'binding' }>();
  let readonlySet: (ModuleAllow & { kind: 'readonly-set' }) | null = null;
  for (const entry of allowlist) {
    if (entry.kind === 'readonly-set') {
      if (readonlySet) throw new Error('duplicate readonly-set allowlist entry');
      readonlySet = entry;
      continue;
    }
    const key = allowKey(entry.file, entry.name);
    if (bindings.has(key)) throw new Error(`duplicate allowlist entry ${entry.file} ${entry.name}`);
    bindings.set(key, entry);
  }
  return { bindings, readonlySet };
}

function isReadonlySet(row: ModuleFinding): boolean {
  return row.kind === 'set' && row.keyword === 'const' && !row.mutated;
}

/** 发现没有落到白名单上。 */
export function unlistedModuleState(
  findings: readonly ModuleFinding[],
  allowlist: readonly ModuleAllow[] = SERVER_MODULE_ALLOWLIST,
): string[] {
  const { bindings, readonlySet } = indexAllowlist(allowlist);
  const lines: string[] = [];
  for (const row of findings) {
    if (bindings.has(allowKey(row.file, row.name))) continue;
    if (readonlySet && isReadonlySet(row)) continue;
    lines.push(`${row.file}:${row.line} ${row.name} 不在白名单`);
  }
  return lines;
}

/** 白名单项在扫描结果里已经没有声明。切换 PR 要删掉这一项。 */
export function staleAllowEntries(
  findings: readonly ModuleFinding[],
  allowlist: readonly ModuleAllow[] = SERVER_MODULE_ALLOWLIST,
): string[] {
  const { bindings, readonlySet } = indexAllowlist(allowlist);
  const used = new Set<string>();
  let usedReadonly = false;
  for (const row of findings) {
    const key = allowKey(row.file, row.name);
    if (bindings.has(key)) used.add(key);
    else if (readonlySet && isReadonlySet(row)) usedReadonly = true;
  }
  const lines: string[] = [];
  for (const entry of bindings.values()) {
    if (!used.has(allowKey(entry.file, entry.name))) {
      lines.push(`白名单 ${entry.file} ${entry.name}（${entry.taskId}）已没有模块级声明`);
    }
  }
  if (readonlySet && !usedReadonly) lines.push('白名单里的只读常量 Set 已没有模块级声明');
  return lines;
}

export function loadServerSources(serverDir: string): SourceText[] {
  const files: SourceText[] = [];
  const walk = (abs: string, rel: string) => {
    for (const ent of fs.readdirSync(abs, { withFileTypes: true })) {
      const child = rel ? `${rel}/${ent.name}` : ent.name;
      const absChild = path.join(abs, ent.name);
      if (ent.isDirectory()) {
        walk(absChild, child);
        continue;
      }
      if (!ent.isFile() || !SOURCE_EXT.test(ent.name) || ent.name.endsWith('.d.ts')) continue;
      files.push({
        path: `src/server/${child.replaceAll('\\', '/')}`,
        text: fs.readFileSync(absChild, 'utf8'),
      });
    }
  };
  walk(serverDir, '');
  files.sort((a, b) => a.path.localeCompare(b.path));
  return files;
}

describe('Q28-03 src/server 模块级可变状态', () => {
  const serverDir = path.resolve(__dirname, '../../src/server');

  it('白名单每项都有理由和任务号，条数不超过上限', () => {
    expect(SERVER_MODULE_ALLOWLIST.length).toBe(MAX_SERVER_MODULE_ALLOWLIST);
    const keys = new Set<string>();
    let readonlySets = 0;
    for (const entry of SERVER_MODULE_ALLOWLIST) {
      expect(entry.reason.trim().length).toBeGreaterThan(0);
      expect(entry.taskId).toMatch(TASK_ID);
      if (entry.kind === 'readonly-set') {
        readonlySets += 1;
        continue;
      }
      expect(entry.file.startsWith('src/server/')).toBe(true);
      expect(entry.file.includes('\\')).toBe(false);
      const key = allowKey(entry.file, entry.name);
      expect(keys.has(key)).toBe(false);
      keys.add(key);
    }
    expect(readonlySets).toBe(1);
  });

  it('函数、方法和类实例字段里的 Map 不算模块级', () => {
    const text = [
      'export function f() { const extra = new Map<string, number>(); let xs: number[] = []; }',
      'export class Box { rows = new Map<string, number>(); }',
      'class Local { method() { return new Set([1]); } }',
    ].join('\n');
    expect(scanModuleState([{ path: 'src/server/extra.ts', text }])).toEqual([]);
  });

  it('新增模块级 Map、可变 Set 或 let 时失败', () => {
    const map = 'export const extra = new Map<string, number>();\n';
    const mutableSet = 'const extra = new Set<string>();\nextra.add("a");\n';
    const typed = 'let extra: number[] = [];\n';
    const bare = 'let shapeCounter = 2;\n';
    for (const text of [map, mutableSet, typed, bare]) {
      const lines = unlistedModuleState(scanModuleState([{ path: 'src/server/extra.ts', text }]));
      expect(lines.join('\n')).toContain('src/server/extra.ts');
      expect(lines.join('\n')).toContain('不在白名单');
    }
    const frozen = scanModuleState([
      { path: 'src/server/extra.ts', text: 'const EXTRA = new Set(["a"]);\n' },
    ]);
    expect(unlistedModuleState(frozen)).toEqual([]);
  });

  it('src/server 的模块级 Map、Set 和 let 都在白名单里', () => {
    const files = loadServerSources(serverDir);
    expect(files.length).toBeGreaterThan(50);
    const findings = scanModuleState(files);
    expect(unlistedModuleState(findings)).toEqual([]);
    expect(staleAllowEntries(findings)).toEqual([]);

    const withMap = [
      ...files,
      { path: 'src/server/extra.ts', text: 'export const extra = new Map<string, number>();\n' },
    ];
    expect(unlistedModuleState(scanModuleState(withMap)).join('\n')).toContain(
      'src/server/extra.ts',
    );
  });

  it('绑定删掉后原来的白名单项必须一起删', () => {
    const findings = scanModuleState(loadServerSources(serverDir));
    const kept = findings.filter(
      (row) => row.name !== 'windows' || row.file !== 'src/server/http/rate-limit.ts',
    );
    expect(staleAllowEntries(kept).join('\n')).toContain(
      '白名单 src/server/http/rate-limit.ts windows（keep）已没有模块级声明',
    );
  });
});
