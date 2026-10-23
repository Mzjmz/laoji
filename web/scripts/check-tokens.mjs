// check41 式 token lint：扫 src/ 下 ts/tsx/css，违规即 exit 1（CI 里随 pnpm lint 跑）。
// 规则：字号只 12/14/16/28；圆角只 var(--r)/16px/胶囊；颜色只用 token（HEX/rgb 只允许出现在 globals.css 的 :root）；
// 禁 text-lg/xl/2xl…、rounded-sm/md/lg/xl、Tailwind 任意值 text-[..px]/rounded-[..]/bg-[#..]、默认色板类。
import fs from 'node:fs';
import path from 'node:path';
const ROOT = path.resolve(import.meta.dirname, '../src');
const ALLOWED_FS = new Set([12, 14, 16, 28]);
const files = [];
(function walk(d) {
  for (const f of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, f.name);
    if (f.isDirectory()) {
      if (f.name !== 'generated') walk(p);
    } else if (/\.(tsx?|css)$/.test(f.name)) files.push(p);
  }
})(process.argv[2] ? path.resolve(process.argv[2]) : ROOT);
const bad = [];
const TW_BANNED = [
  [/\btext-(lg|xl|[2-9]xl)\b/, '禁用字号类'],
  [/\brounded-(sm|md|lg|xl|2xl|3xl)\b/, '禁用圆角类（6/8px 等）'],
  [/\brounded-\[[^\]]+\]/, '任意圆角'],
  [/\btext-\[\d+(\.\d+)?(px|rem|em)\]/, '任意字号'],
  [
    /\b(bg|text|border|ring|fill|stroke|from|to|via|shadow|outline|decoration)-\[(#|rgb|hsl)[^\]]*\]/,
    '任意颜色',
  ],
  [
    /\b(bg|text|border|ring|fill|stroke|from|to|via)-(slate|gray|zinc|neutral|stone|red|amber|yellow|lime|emerald|teal|cyan|sky|indigo|violet|purple|fuchsia|rose)-\d{2,3}\b/,
    '默认色板',
  ],
];
for (const f of files) {
  const rel = path.relative(path.resolve(import.meta.dirname, '..'), f);
  let s = fs.readFileSync(f, 'utf8');
  if (f.endsWith('globals.css')) s = s.replace(/:root\s*\{[^}]*\}/, '');
  s.split('\n').forEach((line, i) => {
    if (/check-tokens-ignore/.test(line)) return;
    const at = `${rel}:${i + 1}`;
    for (const m of line.matchAll(/#[0-9A-Fa-f]{3,8}\b/g))
      if (!['#FFFFFF', '#000000', '#FFF', '#000'].includes(m[0].toUpperCase()))
        bad.push(`${at} 非 token 颜色 ${m[0]}`);
    for (const m of line.matchAll(/rgba?\(([^)]*)\)/g))
      if (!/^\s*(0\s*,\s*0\s*,\s*0|255\s*,\s*255\s*,\s*255)\s*,/.test(m[1]))
        bad.push(`${at} rgba 非黑白 ${m[0]}`);
    for (const m of line.matchAll(/font-?size\s*:\s*['"]?(\d+(?:\.\d+)?)px/gi))
      if (!ALLOWED_FS.has(Number(m[1]))) bad.push(`${at} 字号 ${m[1]}px`);
    for (const m of line.matchAll(/border-?radius\s*:\s*['"]?([^;'",}]+)/gi)) {
      const v = m[1].trim();
      if (!['var(--r)', 'var(--pill)', '16px', '999px', '0', 'inherit'].includes(v))
        bad.push(`${at} 圆角 ${v}`);
    }
    for (const [re, msg] of TW_BANNED) {
      const m = line.match(re);
      if (m) bad.push(`${at} ${msg} ${m[0]}`);
    }
  });
}
if (bad.length) {
  console.error('token 检查违规：\n  ' + bad.join('\n  '));
  process.exit(1);
}
console.log(`✓ token 检查通过（${files.length} 个文件）`);
