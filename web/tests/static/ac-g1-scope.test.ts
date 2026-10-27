/**
 * AC-G-1 over web/src/app and web/src/components. Complements scripts/check-scope.mjs (A6); does not rewrite it.
 * Hits print as `file:line rule detail`. Exceptions stay in WHITELIST.
 * Phase-2 interview labels may only be disabled or aria-disabled. PDF export, 复习, 社交, and 同步
 * must not be entries or routes. weixin.qq.com / wx.qq.com are requests; auth.wechat_soon is not.
 */
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

type Rule =
  | 'phase2-enabled'
  | 'phase2-not-disabled'
  | 'pdf-export'
  | 'study'
  | 'social'
  | 'sync'
  | 'wechat-domain';
type Finding = { rule: Rule; file: string; line: number; detail: string };
type SourceFile = { path: string; text: string };
/** file is relative to web/. line 0 matches every line. auth.wechat_soon is not a domain request. */
type Allow = { file: string; line: number; rule: Rule; reason: string };
type Steps = { labels: string[]; phase2: number[] };

const PHASE2 = /模拟面试|面试复盘|面试辅助|mock\s*interview|interview\s*review|interview\s*assist/i;
const PDF =
  /PDF\s*导出|导出\s*(?:为\s*)?PDF|PDF\s*export|export\s*(?:as\s*|to\s*)?PDF|download\s*PDF|下载\s*PDF/i;
const WX = /(?:^|[^a-z0-9])((?:[a-z0-9-]+\.)*(?:weixin\.qq\.com|wx\.qq\.com))(?![a-z0-9])/i;
const SEGMENTS: [Rule, RegExp][] = [
  [
    'phase2-enabled',
    /^(?:mock-interview|interview-review|interview-assist|debrief|模拟面试|面试复盘|面试辅助)$/i,
  ],
  ['pdf-export', /^(?:pdf|pdf-export|export-pdf)$/i],
  ['study', /^(?:review|reviews|study|复习)$/i],
  ['social', /^(?:social|community|社交)$/i],
  ['sync', /^(?:sync|cloud-sync|多端同步)$/i],
];
const WHITELIST: Allow[] = [];
const WEB = path.resolve(__dirname, '../..');

function formatHit(hit: Finding): string {
  return `${hit.file}:${hit.line} ${hit.rule} ${hit.detail}`;
}

function applyWhitelist(hits: readonly Finding[], allow: readonly Allow[]): Finding[] {
  return hits.filter(
    (hit) =>
      !allow.some(
        (item) =>
          item.rule === hit.rule &&
          item.file === hit.file &&
          (item.line === 0 || item.line === hit.line),
      ),
  );
}

function parse(file: string, text: string): ts.SourceFile {
  const kind = /\.(tsx|jsx)$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
}

function lineOf(sf: ts.SourceFile, node: ts.Node): number {
  return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
}

function segmentRule(seg: string): Rule | null {
  return SEGMENTS.find(([, re]) => re.test(seg))?.[0] ?? null;
}

function pathSegments(text: string): string[] {
  const trimmed = text.trim();
  let pathname = '';
  if (trimmed.startsWith('/')) pathname = trimmed;
  else if (/^https?:\/\//i.test(trimmed)) {
    try {
      pathname = new URL(trimmed).pathname;
    } catch {
      return [];
    }
  } else return [];
  return pathname
    .split(/[?#]/, 1)[0]
    .split('/')
    .filter((seg) => seg && !seg.startsWith('{') && !seg.startsWith('['));
}

function banned(text: string): Rule[] {
  const rules: Rule[] = [];
  const flat = text.replace(/\s+/g, ' ').trim();
  if (PDF.test(flat)) rules.push('pdf-export');
  if (/复习/.test(flat)) rules.push('study');
  if (/社交|分享广场|\bsocial\b/i.test(flat)) rules.push('social');
  if (/多端同步|云同步|数据同步|账号同步/.test(flat) || /(?:^|\s)(?:同步|sync)(?:\s|$)/i.test(flat))
    rules.push('sync');
  return rules;
}

function push(hits: Finding[], rule: Rule, file: string, line: number, detail: string) {
  hits.push({ rule, file, line, detail: detail.replace(/\s+/g, ' ').trim().slice(0, 80) });
}

function attrNamed(open: ts.JsxOpeningLikeElement, name: string): ts.JsxAttribute | undefined {
  for (const prop of open.attributes.properties) {
    if (ts.isJsxAttribute(prop) && ts.isIdentifier(prop.name) && prop.name.text === name)
      return prop;
  }
  return undefined;
}

function attrLiteral(attr: ts.JsxAttribute | undefined): string | null {
  if (!attr?.initializer) return attr ? '' : null;
  const init = attr.initializer;
  if (ts.isStringLiteral(init)) return init.text;
  if (!ts.isJsxExpression(init) || !init.expression) return null;
  const expr = init.expression;
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) return expr.text;
  if (expr.kind === ts.SyntaxKind.TrueKeyword) return 'true';
  if (expr.kind === ts.SyntaxKind.FalseKeyword) return 'false';
  return null;
}

function isDisabled(open: ts.JsxOpeningLikeElement): boolean {
  const disabled = attrLiteral(attrNamed(open, 'disabled'));
  return (
    disabled === '' ||
    disabled === 'true' ||
    attrLiteral(attrNamed(open, 'aria-disabled')) === 'true'
  );
}

function isControl(open: ts.JsxOpeningLikeElement): boolean {
  const tag = ts.isIdentifier(open.tagName)
    ? open.tagName.text
    : ts.isPropertyAccessExpression(open.tagName)
      ? open.tagName.name.text
      : open.tagName.getText();
  if (tag === 'button' || tag === 'Button') return true;
  if ((tag === 'a' || tag === 'Link') && (attrNamed(open, 'onClick') || attrNamed(open, 'href')))
    return true;
  return !!attrNamed(open, 'onClick') || attrLiteral(attrNamed(open, 'role')) === 'button';
}

function blobOf(el: ts.JsxElement | ts.JsxSelfClosingElement): string {
  const open = ts.isJsxElement(el) ? el.openingElement : el;
  const bits: string[] = [];
  for (const key of ['aria-label', 'title']) {
    const text = attrLiteral(attrNamed(open, key));
    if (text) bits.push(text);
  }
  const walk = (node: ts.Node) => {
    if (ts.isJsxText(node)) bits.push(node.text);
    else if (
      ts.isJsxExpression(node) &&
      node.expression &&
      (ts.isStringLiteral(node.expression) || ts.isNoSubstitutionTemplateLiteral(node.expression))
    )
      bits.push(node.expression.text);
    else ts.forEachChild(node, walk);
  };
  if (ts.isJsxElement(el)) el.children.forEach(walk);
  return bits.join(' ');
}

function hasLabel(node: ts.Node, label: string): boolean {
  if (!label) return false;
  let found = false;
  const walk = (child: ts.Node) => {
    if (found) return;
    const inJsx =
      ts.isIdentifier(child) && child.text === label && ts.isJsxExpression(child.parent);
    if (inJsx) found = true;
    else ts.forEachChild(child, walk);
  };
  walk(node);
  return found;
}

function readSteps(files: readonly SourceFile[]): Steps {
  const file =
    files.find((item) => item.path.endsWith('components/prep/model.ts')) ??
    files.find((item) => /const STEPS = \[/.test(item.text));
  const body = file?.text.match(/const STEPS = \[([\s\S]*?)\]/)?.[1] ?? '';
  const labels = [...body.matchAll(/['"]([^'"]+)['"]/g)].map((item) => item[1]);
  return { labels, phase2: labels.flatMap((label, index) => (PHASE2.test(label) ? [index] : [])) };
}

function splitIndices(cond: ts.Expression, name: string, uni: readonly number[]) {
  const matched = new RegExp(`^${name}(===?|!==?|<=|>=|<|>)(\\d+)$`).exec(
    cond.getText().replace(/\s+/g, ''),
  );
  if (!matched) return null;
  const op = matched[1];
  const n = Number(matched[2]);
  const yes = uni.filter((i) =>
    op.startsWith('!=')
      ? i !== n
      : op.startsWith('==')
        ? i === n
        : op === '<'
          ? i < n
          : op === '<='
            ? i <= n
            : op === '>'
              ? i > n
              : i >= n,
  );
  const keep = new Set(yes);
  return { yes, no: uni.filter((i) => !keep.has(i)) };
}

function scan(files: readonly SourceFile[]): Finding[] {
  const steps = readSteps(files);
  const hits: Finding[] = [];
  for (const file of files) {
    const rel = file.path.replaceAll('\\', '/');
    const route = /^src\/app\/(.+)\/(?:page|route)\.(?:tsx?|jsx?)$/.exec(rel);
    for (const seg of route?.[1]?.split('/') ?? []) {
      if (!seg || /^[(@_\[]/.test(seg)) continue;
      const rule = segmentRule(seg);
      if (rule) push(hits, rule, rel, 1, `route /${seg}`);
    }
    const sf = parse(rel, file.text);
    scanLiterals(sf, rel, hits);
    scanJsx(sf, rel, sf, { label: '', phaseHere: false }, hits);
    if (steps.phase2.length) scanSteps(sf, rel, steps, hits);
    scanNavText(file.text, rel, hits);
  }
  const seen = new Set<string>();
  return hits
    .filter((hit) => {
      const key = `${hit.file}:${hit.line}:${hit.rule}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort(
      (a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.rule.localeCompare(b.rule),
    );
}

function scanLiterals(sf: ts.SourceFile, file: string, hits: Finding[]) {
  const note = (node: ts.Node, text: string) => {
    const host = WX.exec(text);
    WX.lastIndex = 0;
    if (host?.[1]) push(hits, 'wechat-domain', file, lineOf(sf, node), host[1]);
    for (const seg of pathSegments(text)) {
      const rule = segmentRule(seg);
      if (rule) push(hits, rule, file, lineOf(sf, node), `route /${seg}`);
    }
  };
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) note(node, node.text);
    else if (
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node) ||
      ts.isJsxText(node)
    )
      note(node, node.text);
    ts.forEachChild(node, visit);
  };
  visit(sf);
}

function scanJsx(
  root: ts.Node,
  file: string,
  sf: ts.SourceFile,
  ctx: { label: string; phaseHere: boolean },
  hits: Finding[],
) {
  const visit = (node: ts.Node, shielded: boolean, inEnabled: boolean) => {
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const open = ts.isJsxElement(node) ? node.openingElement : node;
      const disabled = isDisabled(open);
      const enabled = isControl(open) && !disabled;
      if (enabled && ctx.phaseHere && hasLabel(node, ctx.label))
        push(hits, 'phase2-enabled', file, lineOf(sf, open), 'phase-2 step is clickable');
      if (isControl(open)) {
        const blob = blobOf(node);
        if (!disabled && PHASE2.test(blob))
          push(hits, 'phase2-enabled', file, lineOf(sf, open), blob);
        for (const rule of banned(blob)) push(hits, rule, file, lineOf(sf, open), blob);
      }
      if (ts.isJsxElement(node))
        for (const child of node.children) visit(child, shielded || disabled, inEnabled || enabled);
      return;
    }
    if (ts.isJsxFragment(node)) {
      for (const child of node.children) visit(child, shielded, inEnabled);
      return;
    }
    if (
      ctx.label &&
      ctx.phaseHere &&
      !shielded &&
      !inEnabled &&
      ts.isJsxExpression(node) &&
      node.expression &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === ctx.label
    )
      push(
        hits,
        'phase2-not-disabled',
        file,
        lineOf(sf, node),
        'phase-2 step lacks disabled/aria-disabled',
      );
    ts.forEachChild(node, (child) => visit(child, shielded, inEnabled));
  };
  visit(root, false, false);
}

function scanSteps(sf: ts.SourceFile, file: string, steps: Steps, hits: Finding[]) {
  const universe = steps.labels.map((_, index) => index);
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'map' &&
      ts.isIdentifier(node.expression.expression) &&
      node.expression.expression.text === 'STEPS'
    ) {
      const fn = node.arguments[0];
      if (fn && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) {
        const label = ts.isIdentifier(fn.parameters[0]?.name) ? fn.parameters[0].name.text : '';
        const index = ts.isIdentifier(fn.parameters[1]?.name) ? fn.parameters[1].name.text : '';
        walk(fn.body, universe, label, index);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);

  function walk(node: ts.Node | undefined, uni: readonly number[], label: string, index: string) {
    if (!node || !uni.length) return;
    if (ts.isParenthesizedExpression(node)) return walk(node.expression, uni, label, index);
    if (ts.isConditionalExpression(node) && index) {
      const split = splitIndices(node.condition, index, uni);
      if (split) {
        walk(node.whenTrue, split.yes, label, index);
        walk(node.whenFalse, split.no, label, index);
        return;
      }
    }
    scanJsx(
      node,
      file,
      sf,
      { label, phaseHere: uni.some((item) => steps.phase2.includes(item)) },
      hits,
    );
  }
}

function scanNavText(text: string, file: string, hits: Finding[]) {
  for (const match of text.matchAll(/(?:^|[^\w-])label\s*:\s*(['"])([^'"]+)\1/g)) {
    const at = match.index ?? 0;
    const around = text.slice(Math.max(0, at - 180), at + 80);
    if (!/\b(?:href|to|onClick)\s*:/.test(around)) continue;
    const line = text.slice(0, at).split('\n').length;
    const disabled = /\bdisabled\s*:\s*true\b/.test(around);
    const label = match[2] ?? '';
    if (!disabled && PHASE2.test(label)) push(hits, 'phase2-enabled', file, line, label);
    for (const rule of banned(label)) push(hits, rule, file, line, label);
  }
}

function loadTree(): SourceFile[] {
  const files: SourceFile[] = [];
  const walk = (dir: string, rel: string) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name === 'node_modules' || ent.name === '.next') continue;
      const abs = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(abs, `${rel}/${ent.name}`);
      else if (/\.(tsx?|jsx?|mjs)$/.test(ent.name))
        files.push({ path: `${rel}/${ent.name}`, text: fs.readFileSync(abs, 'utf8') });
    }
  };
  walk(path.join(WEB, 'src', 'app'), 'src/app');
  walk(path.join(WEB, 'src', 'components'), 'src/components');
  return files;
}

const MODEL: SourceFile = {
  path: 'src/components/prep/model.ts',
  text: `export const STEPS = ['岗位解析', '面试押题', '面试辅助', '模拟面试', '面试复盘'] as const;\n`,
};

const BAD = `import { STEPS } from './model';
export function Bad() {
  const ready = false;
  return <div>
    <button type="button">模拟面试</button>
    <a href="/interview-review">面试复盘</a>
    <Link href="/interview-assist">面试辅助</Link>
    <button type="button" disabled={ready}>模拟面试</button>
    <button type="button">导出 PDF</button>
    <a href="/review">复习</a>
    <a href="/social">社交</a>
    <button type="button">同步</button>
    <button type="button" disabled>复习</button>
    <button onClick={() => fetch('https://open.weixin.qq.com/sns/userinfo')}>微信</button>
    <img src="https://res.wx.qq.com/a.png" alt="" />
    {STEPS.map((label, i) => <a href="/phase2">{label}</a>)}
    {STEPS.map((label, i) => i === 0 ? <a href="/prep">{label}</a> : <span className="text-fg-3">{label}</span>)}
  </div>;
}
`;

const GREY = `import { STEPS } from './model';
export const NAV = [{ href: '/prep', label: '模拟面试', disabled: true }];
export function Grey() {
  return <section>
    <p>不做模拟面试、面试复盘、面试辅助、PDF 导出、复习、社交和多端同步。</p>
    <p>上传 JD（pdf / md / txt），支持 PDF / MD / TXT。</p>
    <button type="button" disabled>模拟面试</button>
    <button type="button" disabled={true}>模拟面试</button>
    <button type="button" aria-disabled="true">面试复盘</button>
    <span aria-disabled="true">面试辅助</span>
    {STEPS.map((label, i) => i === 0 ? <a href="/prep">{label}</a> : <span aria-disabled="true">{label}</span>)}
    <button type="button" onClick={() => toast(t('auth.wechat_soon'), 'auth.wechat_soon')}>微信登录</button>
    {/* https://open.weixin.qq.com/sns/oauth2 and https://wx.qq.com/ stay comments */}
  </section>;
}
`;

const NAV_BAD: SourceFile = {
  path: 'src/components/nav.ts',
  text: "export const NAV = [{ href: '/square', label: '社交' }];\n",
};

function hasHit(hits: readonly Finding[], file: string, rule: Rule) {
  return hits.some((hit) => hit.file === file && hit.rule === rule);
}

describe('AC-G-1 scope static', () => {
  it('AC-G-1 违规样本打印 file:line：可用面试入口、禁入入口/路由、微信域名', () => {
    const hits = scan([
      MODEL,
      { path: 'src/components/Bad.tsx', text: BAD },
      NAV_BAD,
      { path: 'src/app/sync/page.tsx', text: 'export default function Page() { return null; }\n' },
      {
        path: 'src/app/pdf-export/page.tsx',
        text: 'export default function Page() { return null; }\n',
      },
    ]);
    const printed = hits.map(formatHit);
    expect(
      printed.every((line) => /^[^:]+:\d+ \S+ /.test(line)),
      printed.join('\n'),
    ).toBe(true);
    for (const rule of [
      'phase2-enabled',
      'phase2-not-disabled',
      'pdf-export',
      'study',
      'social',
      'sync',
      'wechat-domain',
    ] as const)
      expect(hasHit(hits, 'src/components/Bad.tsx', rule), printed.join('\n')).toBe(true);
    expect(hasHit(hits, 'src/components/nav.ts', 'social')).toBe(true);
    expect(hasHit(hits, 'src/app/sync/page.tsx', 'sync')).toBe(true);
    expect(hasHit(hits, 'src/app/pdf-export/page.tsx', 'pdf-export')).toBe(true);
    expect(printed.some((line) => line.includes('weixin.qq.com'))).toBe(true);
    expect(printed.some((line) => line.includes('wx.qq.com'))).toBe(true);
  });

  it('AC-G-1 仅 disabled/aria-disabled 的面试步骤与 auth.wechat_soon 通过', () => {
    expect(readSteps([MODEL]).labels.slice(2, 5)).toEqual(['面试辅助', '模拟面试', '面试复盘']);
    const hits = scan([
      MODEL,
      { path: 'src/components/Grey.tsx', text: GREY },
      { path: 'src/app/api/v1/exports/route.ts', text: "export const POST = '/api/v1/exports';\n" },
    ]);
    expect(hits, hits.map(formatHit).join('\n')).toEqual([]);
  });

  it('AC-G-1 白名单在测试内按 file:line 放行，其余仍报出', () => {
    const hits = scan([MODEL, { path: 'src/components/Bad.tsx', text: BAD }]);
    const listed = hits.find((hit) => hit.file === 'src/components/Bad.tsx');
    expect(listed, hits.map(formatHit).join('\n')).toBeTruthy();
    const kept = applyWhitelist(hits, [
      {
        file: listed!.file,
        line: listed!.line,
        rule: listed!.rule,
        reason: 'fixture drops one file:line',
      },
    ]);
    expect(
      kept.some(
        (hit) =>
          hit.file === listed!.file && hit.line === listed!.line && hit.rule === listed!.rule,
      ),
    ).toBe(false);
    expect(kept.length).toBe(hits.length - 1);
    expect(applyWhitelist(hits, WHITELIST)).toEqual(hits);
  });

  it('AC-G-1 web/src/app 与 components 无可用越界入口，也不请求微信域名', () => {
    const files = loadTree();
    expect(readSteps(files).labels.slice(2, 5)).toEqual(['面试辅助', '模拟面试', '面试复盘']);
    const hits = applyWhitelist(scan(files), WHITELIST);
    expect(hits, hits.map(formatHit).join('\n')).toEqual([]);
  });
});
