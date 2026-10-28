/**
 * 附录 F：读 docs/spec/error-codes.json 的 copy，扫描 web/src 的 .tsx 字面量。
 * 字面量等于任一原文，或含有不少于 6 字的原文、不少于 9 字的句段（。！？切开），
 * 且不在 t() 参数里，就失败。JSX 文本算字面量。注释和类型位置不算。
 * 不足 4 字的原文（取消 / 继续）和普通按钮撞车，不扫。
 * .ts 只额外扫 src/lib/chat/api.ts（检测串白名单）。生成物和 src/server 不扫。
 * AC-G-13 的附录 E 行仍是 PPT 下载，本文件不改那一行。
 */
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

type SourceFile = { path: string; text: string };
type Phrase = { text: string; keys: string[]; full: boolean };
type Finding = { file: string; line: number; keys: string[]; detail: string };
type Allow = { file: string; key: string; reason: string };
type Kept = Finding & { reason: string };

const REASON_DUP = 'CategoryActions duplicate-name';
const REASON_TAG = 'lib/chat/api.ts qa.non_kb_tag detection string';
const REASON_Q19 = 'remove after Q19-10';
const REASON_TITLE = 'pre-existing entry.draft_overwrite_title';
const REASON_EMPTY = 'pre-existing space.empty';

const WEB = path.resolve(__dirname, '../..');
const COPY_PATH = path.join(WEB, '../docs/spec/error-codes.json');
const API_TS = 'src/lib/chat/api.ts';
const MIN_EXACT = 4;
const MIN_CONTAINS = 6;
const MIN_CLAUSE = 9;

const ALLOW: Allow[] = [
  {
    file: 'src/app/knowledge/_components/CategoryActions.tsx',
    key: 'category.name_exists',
    reason: REASON_DUP,
  },
  { file: API_TS, key: 'qa.non_kb_tag', reason: REASON_TAG },
  {
    file: 'src/components/prep/StateCells.tsx',
    key: 'prep.card_deleted',
    reason: REASON_Q19,
  },
  {
    file: 'src/components/prep/StateCells.tsx',
    key: 'prep.match_no_resume',
    reason: REASON_Q19,
  },
  {
    file: 'src/components/prep/StateCells.tsx',
    key: 'prep.upload_resume_cta',
    reason: REASON_Q19,
  },
  {
    file: 'src/components/prep/StateCells.tsx',
    key: 'prep.match_guide',
    reason: REASON_Q19,
  },
  {
    file: 'src/app/login/_components/LoginScreen.tsx',
    key: 'prep.coming_soon',
    reason: REASON_Q19,
  },
  {
    file: 'src/app/knowledge/entries/_components/EntryEditor.tsx',
    key: 'entry.draft_overwrite_title',
    reason: REASON_TITLE,
  },
  {
    file: 'src/app/knowledge/_components/EntryList.tsx',
    key: 'space.empty',
    reason: REASON_EMPTY,
  },
];

function readCopy(json = fs.readFileSync(COPY_PATH, 'utf8')): Record<string, string> {
  const parsed = JSON.parse(json) as { copy?: Record<string, string> };
  if (!parsed.copy) throw new Error('error-codes.json 缺少 copy');
  return parsed.copy;
}

function norm(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function chars(text: string): number {
  return [...text].length;
}

/** 全文至少 4 字；句段至少 9 字，且必须短于全文。同一句只留一条，全文优先。 */
export function buildPhrases(copy: Record<string, string>): Phrase[] {
  const map = new Map<string, { keys: Set<string>; full: boolean }>();
  const add = (text: string, key: string, full: boolean) => {
    const value = norm(text);
    if (chars(value) < (full ? MIN_EXACT : MIN_CLAUSE)) return;
    const row = map.get(value) ?? { keys: new Set<string>(), full: false };
    row.keys.add(key);
    row.full = row.full || full;
    map.set(value, row);
  };
  for (const [key, value] of Object.entries(copy)) {
    if (typeof value !== 'string') continue;
    const whole = norm(value);
    add(whole, key, true);
    for (const part of whole.split(/[。！？]/)) {
      const clause = norm(part);
      if (clause && clause !== whole) add(clause, key, false);
    }
  }
  return [...map.entries()]
    .map(([text, row]) => ({ text, keys: [...row.keys].sort(), full: row.full }))
    .sort((a, b) => b.text.length - a.text.length || a.text.localeCompare(b.text));
}

function lineOf(sf: ts.SourceFile, node: ts.Node): number {
  return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
}

function isStaticText(node: ts.Node): node is ts.LiteralLikeNode | ts.JsxText {
  return (
    ts.isStringLiteral(node) ||
    ts.isNoSubstitutionTemplateLiteral(node) ||
    ts.isTemplateHead(node) ||
    ts.isTemplateMiddle(node) ||
    ts.isTemplateTail(node) ||
    ts.isJsxText(node)
  );
}

/** 字面量本身（或包在括号 / 三元 / 模板里）是 t() 的参数。 */
function isViaT(node: ts.Node): boolean {
  let current = node;
  for (;;) {
    const parent = current.parent;
    if (!parent) return false;
    if (
      ts.isParenthesizedExpression(parent) ||
      ts.isAsExpression(parent) ||
      ts.isSatisfiesExpression(parent) ||
      ts.isNonNullExpression(parent) ||
      ts.isConditionalExpression(parent) ||
      ts.isTemplateSpan(parent) ||
      ts.isTemplateExpression(parent)
    ) {
      current = parent;
      continue;
    }
    if (!ts.isCallExpression(parent) || !parent.arguments.some((arg) => arg === current))
      return false;
    const expr = parent.expression;
    if (ts.isIdentifier(expr) && expr.text === 't') return true;
    if (ts.isPropertyAccessExpression(expr) && expr.name.text === 't') return true;
    return false;
  }
}

function bestPhrase(text: string, phrases: readonly Phrase[]): Phrase | null {
  let best: Phrase | null = null;
  let score = -1;
  for (const phrase of phrases) {
    const size = chars(phrase.text);
    const equal = text === phrase.text;
    const containsFull =
      phrase.full && !equal && size >= MIN_CONTAINS && text.includes(phrase.text);
    const containsClause = !phrase.full && text.includes(phrase.text);
    if (!equal && !containsFull && !containsClause) continue;
    const next = (equal ? 2_000_000 : containsFull ? 1_000_000 : 0) + size;
    if (next > score) {
      best = phrase;
      score = next;
    }
  }
  return best;
}

export function scanCopyLiterals(
  files: readonly SourceFile[],
  phrases: readonly Phrase[],
): Finding[] {
  const findings: Finding[] = [];
  for (const file of files) {
    const sf = ts.createSourceFile(
      file.path,
      file.text,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TSX,
    );
    const visit = (node: ts.Node) => {
      if (
        isStaticText(node) &&
        !(node.parent && ts.isLiteralTypeNode(node.parent)) &&
        !isViaT(node)
      ) {
        const text = norm(node.text);
        const phrase = text ? bestPhrase(text, phrases) : null;
        if (phrase) {
          findings.push({
            file: file.path,
            line: lineOf(sf, node),
            keys: phrase.keys,
            detail: text.slice(0, 80),
          });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  findings.sort(
    (a, b) =>
      a.file.localeCompare(b.file) || a.line - b.line || a.keys.join().localeCompare(b.keys.join()),
  );
  return findings;
}

function reasonFor(hit: Finding): string | null {
  const reasons: string[] = [];
  for (const key of hit.keys) {
    const row = ALLOW.find((item) => item.file === hit.file && item.key === key);
    if (!row) return null;
    reasons.push(row.reason);
  }
  return [...new Set(reasons)].join('; ');
}

export function applyWhitelist(hits: readonly Finding[]): { kept: Kept[]; dropped: Finding[] } {
  const kept: Kept[] = [];
  const dropped: Finding[] = [];
  for (const hit of hits) {
    const reason = reasonFor(hit);
    if (reason) kept.push({ ...hit, reason });
    else dropped.push(hit);
  }
  return { kept, dropped };
}

export function formatHit(hit: Finding): string {
  return `${hit.file}:${hit.line} ${hit.keys.join('+')} ${hit.detail}`;
}

function signature(hit: Kept): string {
  return `${hit.file} ${hit.keys.join('+')} ${hit.reason}`;
}

function loadSrc(srcDir = path.join(WEB, 'src')): SourceFile[] {
  const files: SourceFile[] = [];
  const walk = (abs: string) => {
    for (const ent of fs.readdirSync(abs, { withFileTypes: true })) {
      if (ent.name === 'node_modules' || ent.name === '.next' || ent.name === 'generated') continue;
      const absChild = path.join(abs, ent.name);
      if (ent.isDirectory()) {
        walk(absChild);
        continue;
      }
      const rel = path.relative(WEB, absChild).replaceAll('\\', '/');
      if (!ent.isFile() || !(rel.endsWith('.tsx') || rel === API_TS)) continue;
      files.push({ path: rel, text: fs.readFileSync(absChild, 'utf8') });
    }
  };
  walk(srcDir);
  files.sort((a, b) => a.path.localeCompare(b.path));
  return files;
}

describe('附录 F 字面量扫描', () => {
  const copy = readCopy();
  const phrases = buildPhrases(copy);

  it('新增写死的附录 F 原文会失败', () => {
    const link = copy['ppt.link_limit'] ?? '';
    const deleted = copy['prep.card_deleted'] ?? '';
    const clause = (copy['prep.match_guide'] ?? '').split('。')[0] ?? '';
    expect(chars(link)).toBeGreaterThan(MIN_CONTAINS);
    expect(chars(deleted)).toBeGreaterThanOrEqual(MIN_CONTAINS);
    expect(chars(clause)).toBeGreaterThanOrEqual(MIN_CLAUSE);
    const source = [
      `// ${link}`,
      `type Badge = '${copy['prep.coming_soon']}';`,
      `const cancel = '${copy['entry.draft_overwrite_cancel']}';`,
      `const hard = '${link}';`,
      'export function View() {',
      `  return <p>${deleted}</p>;`,
      `  const note = \`toast「${deleted}」\`;`,
      `  return <span>{t('${link}')}</span>;`,
      `  return <span>{i18n.t(\`${clause}。后半被改写\`)}</span>;`,
      '}',
    ].join('\n');
    const hits = scanCopyLiterals([{ path: 'src/app/NewCopy.tsx', text: source }], phrases);
    expect(hits.map(formatHit)).toEqual([
      `src/app/NewCopy.tsx:4 ppt.link_limit ${link}`,
      `src/app/NewCopy.tsx:6 prep.card_deleted ${deleted}`,
      `src/app/NewCopy.tsx:7 prep.card_deleted toast「${deleted}」`,
    ]);
  });

  it('t()、注释和点名白名单放行，换一个文件仍失败', () => {
    const soon = copy['prep.coming_soon'] ?? '';
    const deleted = copy['prep.card_deleted'] ?? '';
    const noResume = copy['prep.match_no_resume'] ?? '';
    const cta = copy['prep.upload_resume_cta'] ?? '';
    const guide = copy['prep.match_guide'] ?? '';
    const clause = guide.split('。')[0] ?? '';
    const variant = `${clause}。写一段自述或记录几条知识，就能计算匹配度`;
    const files: SourceFile[] = [
      {
        path: 'src/app/knowledge/_components/CategoryActions.tsx',
        text: `const NAME_EXISTS = '${copy['category.name_exists']}';`,
      },
      {
        path: API_TS,
        text: `const tagged = content.includes('${copy['qa.non_kb_tag']}');`,
      },
      {
        path: 'src/app/login/_components/LoginScreen.tsx',
        text: `export function Badge() { return <span>${soon}</span>; }`,
      },
      {
        path: 'src/components/prep/StateCells.tsx',
        text: [
          `const sub = 'toast「${deleted}」';`,
          `export function Cell() {`,
          `  return <span>${noResume}</span>;`,
          `  return <span>不放「${cta}」</span>;`,
          `  return <div>${variant}</div>;`,
          '}',
        ].join('\n'),
      },
      {
        path: 'src/app/other.tsx',
        text: `export function Other() { return <span>${soon}</span>; }`,
      },
    ];
    const { kept, dropped } = applyWhitelist(scanCopyLiterals(files, phrases));
    expect(dropped.map(formatHit)).toEqual([`src/app/other.tsx:1 prep.coming_soon ${soon}`]);
    expect(kept.map(signature).sort()).toEqual(
      [
        `src/app/knowledge/_components/CategoryActions.tsx category.name_exists ${REASON_DUP}`,
        `src/app/login/_components/LoginScreen.tsx prep.coming_soon ${REASON_Q19}`,
        `src/components/prep/StateCells.tsx prep.card_deleted ${REASON_Q19}`,
        `src/components/prep/StateCells.tsx prep.match_guide ${REASON_Q19}`,
        `src/components/prep/StateCells.tsx prep.match_no_resume ${REASON_Q19}`,
        `src/components/prep/StateCells.tsx prep.upload_resume_cta ${REASON_Q19}`,
        `${API_TS} qa.non_kb_tag ${REASON_TAG}`,
      ].sort(),
    );
  });

  it('web/src 的命中只剩带原因的白名单', () => {
    expect(phrases.length).toBeGreaterThan(40);
    expect(copy['category.name_exists']).toBeTruthy();
    expect(copy['entry.limit']).toBeTruthy();
    const files = loadSrc();
    expect(files.length).toBeGreaterThan(10);
    expect(files.some((file) => file.path === API_TS)).toBe(true);
    expect(files.some((file) => file.path.endsWith('.ts') && file.path !== API_TS)).toBe(false);
    const { kept, dropped } = applyWhitelist(scanCopyLiterals(files, phrases));
    expect(dropped.map(formatHit)).toEqual([]);
    expect(kept.map(signature).sort()).toEqual(
      [
        `src/app/knowledge/_components/CategoryActions.tsx category.name_exists ${REASON_DUP}`,
        `src/app/knowledge/_components/EntryList.tsx space.empty ${REASON_EMPTY}`,
        `src/app/knowledge/entries/_components/EntryEditor.tsx entry.draft_overwrite_title ${REASON_TITLE}`,
        `src/app/knowledge/entries/_components/EntryEditor.tsx entry.draft_overwrite_title ${REASON_TITLE}`,
        `${API_TS} qa.non_kb_tag ${REASON_TAG}`,
      ].sort(),
    );
    expect(kept.filter((hit) => hit.reason === REASON_Q19)).toHaveLength(0);
  });
});
