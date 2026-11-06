// BE-6 简历脱敏规则引擎（技术方案 §9 / PRD v2.3.1 F09；对照 test-fixtures/redact-reference.mjs）。纯规则，不调模型。
export type SkipKind = 'phone' | 'email' | 'idcard';

const BASIC_HEAD =
  /(个人信息|基本信息|基本资料|个人资料|联系方式|联系信息|personal|contact|profile)/i;
const EXP_HEAD = /(教育|工作|实习|项目|经历|education|experience|employment|work|project)/i;
const PHONE_SRC = '(?<![\\dA-Za-z])(?:\\+?86[\\s-]?)?1[3-9]\\d(?:[\\s-]?\\d){8}(?![\\dA-Za-z])';
const EMAIL_SRC = '[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)+';
const IDCARD_SRC =
  '(?<![\\dA-Za-z])[1-9]\\d{5}(?:18|19|20)\\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\\d|3[01])\\d{3}[\\dXx](?![\\dA-Za-z])';
const phoneRe = (): RegExp => new RegExp(PHONE_SRC, 'g');
const emailRe = (): RegExp => new RegExp(EMAIL_SRC, 'g');
const idcardRe = (): RegExp => new RegExp(IDCARD_SRC, 'g');

/** GB 11643-1999 校验位 */
export function idChecksumOk(id: string): boolean {
  const w = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
  const m = '10X98765432';
  const s = [...id.slice(0, 17)].reduce((a, c, i) => a + Number(c) * w[i], 0);
  return m[s % 11] === id[17].toUpperCase();
}

function isHeading(line: string): string | null {
  const t = line.trim();
  if (/^#{1,6}\s+/.test(t)) return t.replace(/^#{1,6}\s+/, '');
  if (
    t &&
    t.length <= 20 &&
    !/[，。；,.;:：|｜\d]/.test(t) &&
    /^[【[]?[\u4e00-\u9fa5A-Za-z ]+[】\]]?$/.test(t)
  )
    return t;
  return null;
}

function sectionLevel(line: string): number {
  return (line.trim().match(/^(#+)\s/) ?? [, '##'])[1]?.length ?? 2;
}

/** 全文前 ceil(fraction) 个字符（含换行）末字符所在的 1-based 行号。 */
function lineOfLeadingFraction(lines: string[], fraction: number): number {
  const total = lines.reduce((n, line) => n + line.length, 0) + Math.max(lines.length - 1, 0);
  if (total === 0) return 1;
  const need = Math.ceil(total * fraction);
  let seen = 0;
  for (let i = 0; i < lines.length; i++) {
    seen += lines[i].length;
    if (seen >= need) return i + 1;
    if (i < lines.length - 1) {
      seen += 1;
      if (seen >= need) return i + 1;
    }
  }
  return lines.length;
}

function hasExperienceHeading(lines: string[]): boolean {
  return lines.some((line) => {
    const heading = isHeading(line);
    return heading !== null && sectionLevel(line) <= 2 && EXP_HEAD.test(heading);
  });
}

/** 每行是否属于基本信息区 */
export function splitRegions(lines: string[]): boolean[] {
  const basic = new Array<boolean>(lines.length).fill(false);
  // 无经历区标题：基本信息区 = max(10 行, 前 15% 字符所在行)（AC-09-34）。
  if (!hasExperienceHeading(lines)) {
    const limit = Math.max(10, lineOfLeadingFraction(lines, 0.15));
    for (let i = 0; i < lines.length; i++) basic[i] = i < limit;
    return basic;
  }
  let seenExp = false;
  let inBasic = true;
  lines.forEach((l, i) => {
    const h = isHeading(l);
    const level = sectionLevel(l);
    if (h && level <= 2) {
      if (BASIC_HEAD.test(h)) inBasic = true;
      else if (EXP_HEAD.test(h)) {
        seenExp = true;
        inBasic = false;
      } else inBasic = !seenExp;
    }
    basic[i] = inBasic;
  });
  return basic;
}

const LABELS: Array<[RegExp, string]> = [
  [/姓名|name/i, '[姓名]'],
  [/手机|电话|联系电话|座机|tel|phone|mobile/i, '[手机]'],
  [/邮箱|e-?mail/i, '[邮箱]'],
  [/身份证号?|证件号(码)?|护照号?|passport/i, '[证件号]'],
  [/现居地址|现居住地|现居|住址|通讯地址|家庭住址|地址|address/i, 'ADDR'],
  [/出生年月|出生日期|出生|生日|年龄|birth|age/i, '[出生日期]'],
  [/微信|wechat|qq|个人主页|主页|博客|blog|linkedin|github|twitter|微博/i, '[联系方式]'],
  [/民族|政治面貌|婚育状况|婚育|婚姻状况|宗教|信仰|身高|体重|籍贯/i, '[已移除]'],
  // 照片不写占位符（PRD：解析丢弃图片，不保留）。
  [/照片|相片|头像|photo|avatar/i, 'PHOTO'],
];
function cityOf(v: string): string {
  const m =
    v.match(/^(北京|上海|天津|重庆|香港|澳门)/) ??
    v.match(/(?:省|自治区)?([\u4e00-\u9fa5]{2,6}?)市/);
  return m ? m[1] : '';
}
const PAIR = /([\u4e00-\u9fa5A-Za-z-]{1,8})\s*[:：]\s*([^|｜;；\n]*?)(?=\s*(?:[|｜;；]|\s{2,}|$))/g;
const CELLPAIR = /(\|\s*)([\u4e00-\u9fa5A-Za-z-]{1,8})(\s*\|\s*)([^|\n]*?[^|\s][^|\n]*?)(?=\s*\|)/g;
const SPACEPAIR = /^([\u4e00-\u9fa5A-Za-z-]{1,8})(\s{2,})(\S.*?)\s*$/;
const FULLDATE =
  /(?<!\d)(?:19|20)\d{2}[-./年](?:0?[1-9]|1[0-2])[-./月](?:0?[1-9]|[12]\d|3[01])日?(?!\d)/g;
const ADDR_FREE =
  /(?:[\u4e00-\u9fa5]{2,8}(?:省|自治区))?[\u4e00-\u9fa5]{2,6}市[\u4e00-\u9fa5]{1,8}(?:区|县)[\u4e00-\u9fa5A-Za-z0-9 ]{1,30}?(?:路|街|道|大道|弄|巷)[\u4e00-\u9fa5A-Za-z0-9 ]{0,30}?(?:号|室|栋|座|楼)(?:[\u4e00-\u9fa5A-Za-z0-9 ]{0,20}?(?:号|室|栋|座|楼))*/g;

/** 无标签姓名不采用的行：简历/求职标题，以及职务后缀（含「产品经理」）。 */
function isHeadingKw(t: string): boolean {
  return (
    BASIC_HEAD.test(t) ||
    EXP_HEAD.test(t) ||
    /简历|求职|resume|cv/i.test(t) ||
    /(?:经理|工程师|设计师|专员|总监|主管|实习生)$/.test(t)
  );
}
const CN_SUFFIX_OK =
  /^[负参主带独作担在于与和及的等同先女为是曾将已也还把被对从向通获完设开牵推搭实提编了说认表现目个团所、，。；：！？（）()\s]/;

export function nameVariants(fullName: string | null, enNames: string[] = []): string[] {
  const v = new Set<string>();
  if (fullName) {
    v.add(fullName);
    if (/ /.test(fullName)) v.add(fullName.replace(/ /g, ''));
    // 无空格 2–3 字中文名补「首字后单空格」（张伟 → 张 伟，欧阳娜 → 欧 阳娜）。不用复姓表。
    if (/^[\u4e00-\u9fa5]{2,3}$/.test(fullName)) v.add(`${fullName[0]} ${fullName.slice(1)}`);
  }
  for (const e of enNames) {
    const parts = e.split(/\s+/);
    if (parts.length >= 2) {
      v.add(e);
      v.add(parts.slice().reverse().join(' '));
      v.add(parts.join(''));
    }
  }
  if (fullName && /^[A-Za-z]+(?: [A-Za-z]+)+$/.test(fullName))
    v.add(fullName.split(' ').reverse().join(' '));
  return [...v].filter((x) =>
    /^[\u4e00-\u9fa5]+$/.test(x) ? x.length >= 2 : /\s/.test(x) || x.length >= 6,
  );
}

function isCjkVariant(v: string): boolean {
  return /^[\u4e00-\u9fa5]+$/.test(v.replace(/ /g, ''));
}

/** 下一字是汉字且不在后缀白名单时视为更长的名字（「张伟」不命中「张伟明」）。 */
function replaceCjkVariant(input: string, v: string): { s: string; n: number } {
  let out = '';
  let i = 0;
  let n = 0;
  let k: number;
  while ((k = input.indexOf(v, i)) !== -1) {
    const next = input.slice(k + v.length);
    const longer = /[\u4e00-\u9fa5]/.test(next[0] ?? '') && !CN_SUFFIX_OK.test(next);
    if (!longer) n++;
    out += input.slice(i, k) + (longer ? v : '[姓名]');
    i = k + v.length;
  }
  return { s: out + input.slice(i), n };
}

export function replaceName(
  input: string,
  fullName: string | null,
  enNames: string[] = [],
): { s: string; n: number } {
  let s = input;
  let n = 0;
  for (const v of nameVariants(fullName, enNames).sort((a, b) => b.length - a.length)) {
    if (isCjkVariant(v)) {
      const hit = replaceCjkVariant(s, v);
      s = hit.s;
      n += hit.n;
    } else {
      // 连字符、下划线和数字算在同一个词里，避免改写夹具里的 zhangwei-dev。
      const re = new RegExp(
        '(?<![A-Za-z0-9_-])' + v.replace(/ /g, '\\s+') + '(?![A-Za-z0-9_-])',
        'gi',
      );
      s = s.replace(re, () => (n++, '[姓名]'));
    }
  }
  return { s, n };
}

/** 照片、Markdown/HTML 图片和 data:image 都不进入发给模型的文本。 */
function dropImages(input: string): { text: string; n: number } {
  let n = 0;
  const bump = () => {
    n += 1;
    return '';
  };
  return {
    text: input
      .replace(/!\[[^\]]*\]\([^)\n]*\)/g, bump)
      .replace(/<img\b[^>]*>/gi, bump)
      .replace(/data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=]+/gi, bump),
    n,
  };
}

function labelPh(label: string, val: string): string | null {
  if (!val || !val.trim() || /^\[.*\]$/.test(val.trim())) return null;
  for (const [re, ph] of LABELS)
    if (re.test(label) && label.replace(re, '').length <= 2) {
      if (ph === '[姓名]') return null;
      return ph === 'ADDR' ? `${cityOf(val)}[详细地址]` : ph;
    }
  return null;
}

export interface RedactResult {
  text: string;
  count: number;
  fullName: string | null;
}

/** MOCK_REDACT_SKIP=phone|email|idcard（逗号分隔，测试钩子 13）；仅 TEST_HOOKS_ENABLED 时生效 */
export function readSkipFromEnv(env: Record<string, string | undefined> = process.env): SkipKind[] {
  if (!env.TEST_HOOKS_ENABLED || !env.MOCK_REDACT_SKIP) return [];
  return env.MOCK_REDACT_SKIP.split(/[,|]/)
    .map((x) => x.trim())
    .filter((x): x is SkipKind => x === 'phone' || x === 'email' || x === 'idcard');
}

function visiblePh(ph: string): string {
  return ph === 'PHOTO' ? '' : ph;
}

export function redact(input: string, opts: { skip?: SkipKind[] } = {}): RedactResult {
  const skip = new Set(opts.skip ?? []);
  const images = dropImages(input);
  let count = images.n;
  const text = images.text.replace(
    /([\u4e00-\u9fa5]{2,6})[ \t]*\n(市[\u4e00-\u9fa5]{1,8}(?:区|县))/g,
    '$1$2',
  );
  const lines = text.split('\n');
  const basic = splitRegions(lines);
  let fullName: string | null = null;
  lines.forEach((l, i) => {
    if (!fullName && basic[i]) {
      const m = l.match(
        /(?:姓名|name)\s*(?:[:：]|\||\s{2,})\s*([\u4e00-\u9fa5](?: ?[\u4e00-\u9fa5]){1,3}|[A-Za-z]+(?: [A-Za-z]+){1,2})(?![\u4e00-\u9fa5A-Za-z])/i,
      );
      if (m) fullName = m[1];
    }
  });
  if (!fullName) {
    for (let i = 0; i < Math.min(10, lines.length) && !fullName; i++) {
      const t = lines[i].replace(/^#+\s*/, '').trim();
      if (
        basic[i] &&
        /^([\u4e00-\u9fa5]{2,4}|[A-Za-z]+(?: [A-Za-z]+){1,2})$/.test(t) &&
        !isHeadingKw(t)
      )
        fullName = t;
    }
  }
  const firstL = (lines.find((l) => l.trim()) ?? '').replace(/^#+\s*/, '').trim();
  const fm = firstL.match(/^([A-Za-z]+(?: [A-Za-z]+){1,2})\s*[（(]([\u4e00-\u9fa5]{2,4})[）)]$/);
  const enNames: string[] = [];
  if (!fullName && fm) {
    fullName = fm[2];
    enNames.push(fm[1]);
  }
  let spaced: string | null = null;
  const fn0: string | null = fullName;
  if (fn0 && /[\u4e00-\u9fa5] [\u4e00-\u9fa5]/.test(fn0)) {
    spaced = fn0;
    fullName = fn0.replace(/ /g, '');
  }
  lines.forEach((l, i) => {
    if (basic[i] && /姓名|name/i.test(l)) {
      const p = l.match(/[（(]([A-Za-z]+(?: [A-Za-z]+){1,2})[）)]/);
      if (p) enNames.push(p[1]);
    }
  });
  lines.forEach((l, i) => {
    if (basic[i])
      for (const m of l.matchAll(
        /(?:英文名(?:变体)?|english\s*name|拼音)\s*(?:[:：]|\||\s{2,})\s*([A-Za-z]+(?: [A-Za-z]+){1,2})/gi,
      ))
        enNames.push(m[1]);
  });
  const skipLabel = (ph: string): boolean =>
    (ph === '[手机]' && skip.has('phone')) ||
    (ph === '[邮箱]' && skip.has('email')) ||
    (ph === '[证件号]' && skip.has('idcard'));
  const out = lines.map((line, i) => {
    if (!basic[i]) return line;
    let l = line.replace(
      CELLPAIR,
      (all: string, pre: string, label: string, sep: string, val: string) => {
        const ph = labelPh(label, val);
        if (!ph || skipLabel(ph)) return all;
        count++;
        return pre + label + sep + visiblePh(ph);
      },
    );
    l = l.replace(SPACEPAIR, (all: string, label: string, sep: string, val: string) => {
      const ph = labelPh(label, val);
      if (!ph || skipLabel(ph)) return all;
      count++;
      return label + sep + visiblePh(ph);
    });
    l = l.replace(FULLDATE, () => (count++, '[出生日期]'));
    l = l.replace(ADDR_FREE, (m: string, off: number, str: string) => {
      if (
        /^\s*[\u4e00-\u9fa5A-Za-z（()]{0,12}?(有限公司|公司|大厦|园区|研发中心|机房|办公室)/.test(
          str.slice(off + m.length),
        ) ||
        /公司地址|company/i.test(str.slice(off + m.length, off + m.length + 12))
      )
        return m;
      count++;
      return `${cityOf(m)}[详细地址]`;
    });
    return l.replace(PAIR, (all: string, label: string, val: string) => {
      if (!val.trim() || /^\[.*\]$/.test(val.trim())) return all;
      for (const [re, ph] of LABELS)
        if (re.test(label) && label.replace(re, '').length <= 2) {
          if (skipLabel(ph)) return all;
          count++;
          const repl = ph === 'PHOTO' ? '' : ph === 'ADDR' ? `${cityOf(val)}[详细地址]` : ph;
          return all.slice(0, all.length - val.length) + repl;
        }
      return all;
    });
  });
  let s = out.join('\n');
  if (!skip.has('phone')) s = s.replace(phoneRe(), () => (count++, '[手机]'));
  if (!skip.has('email')) s = s.replace(emailRe(), () => (count++, '[邮箱]'));
  if (!skip.has('idcard'))
    s = s.replace(idcardRe(), (m) => (idChecksumOk(m) ? (count++, '[证件号]') : m));
  if (spaced) {
    const hit = replaceCjkVariant(s, spaced);
    s = hit.s;
    count += hit.n;
  }
  const r = replaceName(s, fullName, enNames);
  return { text: r.s, count: count + r.n, fullName };
}

/** 兜底：NFKC + 去掉数字之间的空白和短横，再跑三类正则；返回命中数（>0 则发送前丢掉整段简历） */
export function residual(text: string): number {
  const t = text.normalize('NFKC').replace(/(?<=\d)[\s\-‐‑‒–—−]+(?=\d)/g, '');
  return (
    (t.match(phoneRe()) ?? []).length +
    (t.match(emailRe()) ?? []).length +
    (t.match(idcardRe()) ?? []).filter(idChecksumOk).length
  );
}

/** 累加同一次请求里的替换次数。只记次数，不记原文。 */
export interface PiiMaskTally {
  count: number;
}

/**
 * 与 maskPiiPlaceholders 同一条手机、邮箱、校验通过的身份证规则。
 * 返回占位文本和替换次数。不扩大规则，不做 NFKC。
 */
export function maskPiiCounted(text: string): { text: string; count: number } {
  let count = 0;
  const next = text
    .replace(phoneRe(), () => (count++, '[手机]'))
    .replace(emailRe(), () => (count++, '[邮箱]'))
    .replace(idcardRe(), (m) => (idChecksumOk(m) ? (count++, '[证件号]') : m));
  return { text: next, count };
}

/** 自述 / JD 发送前把手机、邮箱、身份证换成占位符。简历命中则整段丢掉，不走这里。 */
export function maskPiiPlaceholders(text: string, tally?: PiiMaskTally): string {
  const hit = maskPiiCounted(text);
  if (tally) tally.count += hit.count;
  return hit.text;
}

/** AC-09-29 经历区逐字比对 */
export function experienceUnchanged(src: string, out: string, fullName: string | null): number[] {
  const a = src.split('\n');
  const b = out.split('\n');
  const basic = splitRegions(a);
  const diffs: number[] = [];
  a.forEach((l, i) => {
    if (basic[i]) return;
    let e = l
      .replace(phoneRe(), '[手机]')
      .replace(emailRe(), '[邮箱]')
      .replace(idcardRe(), (m) => (idChecksumOk(m) ? '[证件号]' : m));
    if (fullName) e = replaceName(e, fullName).s;
    if (e !== b[i]) diffs.push(i + 1);
  });
  return diffs;
}
