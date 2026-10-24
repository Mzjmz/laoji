import 'server-only';
import { buildZip } from '@/server/export/zip';
import type { PptSkin } from './templates';

const emu = (pt: number) => Math.round(pt * 12700);
const SLIDE_W = 960;
const SLIDE_H = 540;
const BOX_W = 888;
const TITLE_H = 80;
const BODY_H = 384;
const chars = (s: string) => [...s];
const NS_A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS_P = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

export interface DeckPage {
  title: string;
  points: string[];
}

function lineCount(text: string, font: number, width: number): number {
  const cpl = Math.max(1, Math.floor(width / font));
  let n = 0;
  for (const part of text.split('\n')) n += Math.max(1, Math.ceil(chars(part).length / cpl));
  return n;
}

export function fitText(text: string, width: number, height: number, font: number, min: number) {
  const fits = (value: string, size: number) =>
    lineCount(value, size, width) * size * 1.2 <= height + 1e-6;
  if (fits(text, font)) return { text, font };
  if (fits(text, min)) return { text, font: min };
  const all = chars(text);
  let lo = 0;
  let hi = all.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (fits(`${all.slice(0, mid).join('')}…`, min)) lo = mid;
    else hi = mid - 1;
  }
  return { text: `${all.slice(0, lo).join('')}…`, font: min };
}

const esc = (s: string) =>
  s.replace(/[&<>]/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : '&gt;'));

function paragraphs(lines: string[], font: number, color: string): string {
  const rPr = `<a:rPr lang="zh-CN" sz="${font * 100}" dirty="0"><a:solidFill><a:srgbClr val="${color}"/></a:solidFill><a:latin typeface="Arial"/><a:ea typeface="Microsoft YaHei"/><a:cs typeface="Arial"/></a:rPr>`;
  return lines
    .map(
      (line) =>
        `<a:p><a:pPr><a:lnSpc><a:spcPct val="120000"/></a:lnSpc></a:pPr><a:r>${rPr}<a:t>${esc(line)}</a:t></a:r></a:p>`,
    )
    .join('');
}

let shapeId = 2;
function shape(
  name: string,
  x: number,
  y: number,
  w: number,
  h: number,
  body: string,
  fill?: string,
) {
  const id = shapeId++;
  const color = fill ? `<a:solidFill><a:srgbClr val="${fill}"/></a:solidFill>` : '<a:noFill/>';
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${emu(x)}" y="${emu(y)}"/><a:ext cx="${emu(w)}" cy="${emu(h)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${color}</p:spPr><p:txBody><a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0"/><a:lstStyle/>${body}</p:txBody></p:sp>`;
}

function roleOf(index: number, count: number) {
  if (index === 0) return 'cover';
  if (index === count - 1) return 'ending';
  if (index === 1) return 'toc';
  return 'points';
}

function rels(rows: readonly (readonly [string, string, string])[]) {
  const body = rows
    .map(([id, type, target]) => `<Relationship Id="${id}" Type="${type}" Target="${target}"/>`)
    .join('');
  return `${XML}<Relationships xmlns="${REL}">${body}</Relationships>`;
}

function slideXml(page: DeckPage, index: number, count: number, skin: PptSkin) {
  const role = roleOf(index, count);
  shapeId = 2;
  const title = fitText(page.title, BOX_W, TITLE_H, skin.title, skin.titleMin);
  const body = fitText(page.points.join('\n'), BOX_W, BODY_H, skin.body, skin.bodyMin);
  const titleXml = paragraphs([title.text], title.font, skin.ink);
  const bodyXml = paragraphs(body.text.split('\n'), body.font, skin.ink);
  const shapes = [
    shape('accent', 0, 0, SLIDE_W, 10, '<a:p/>', skin.accent),
    shape(role, 36, 28, BOX_W, TITLE_H, titleXml),
    shape(`${role}-body`, 36, 120, BOX_W, BODY_H, bodyXml),
  ].join('');
  return `${XML}<p:sld xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}"><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="${skin.bg}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${shapes}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
}

const THEME = `${XML}<a:theme xmlns:a="${NS_A}" name="laoji"><a:themeElements><a:clrScheme name="laoji"><a:dk1><a:srgbClr val="000000"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="1F1F1F"/></a:dk2><a:lt2><a:srgbClr val="EEEEEE"/></a:lt2><a:accent1><a:srgbClr val="7A45D6"/></a:accent1><a:accent2><a:srgbClr val="2C6BED"/></a:accent2><a:accent3><a:srgbClr val="4A453E"/></a:accent3><a:accent4><a:srgbClr val="888888"/></a:accent4><a:accent5><a:srgbClr val="666666"/></a:accent5><a:accent6><a:srgbClr val="444444"/></a:accent6><a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink></a:clrScheme><a:fontScheme name="laoji"><a:majorFont><a:latin typeface="Arial"/><a:ea typeface="Microsoft YaHei"/><a:cs typeface="Arial"/></a:majorFont><a:minorFont><a:latin typeface="Arial"/><a:ea typeface="Microsoft YaHei"/><a:cs typeface="Arial"/></a:minorFont></a:fontScheme><a:fmtScheme name="laoji"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst><a:lnStyleLst><a:ln w="6350"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme></a:themeElements><a:objectDefaults/><a:extraClrSchemeLst/></a:theme>`;
const MASTER = `${XML}<p:sldMaster xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>`;
const LAYOUT = `${XML}<p:sldLayout xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}" type="blank"><p:cSld name="Blank"><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`;

function contentType(part: string) {
  const kind = part.includes('/slides/')
    ? 'slide'
    : part.includes('slideMaster')
      ? 'slideMaster'
      : part.includes('slideLayout')
        ? 'slideLayout'
        : part.includes('theme')
          ? 'theme'
          : 'presentation.main';
  const ct =
    kind === 'theme'
      ? 'application/vnd.openxmlformats-officedocument.theme+xml'
      : `application/vnd.openxmlformats-officedocument.presentationml.${kind}+xml`;
  return `<Override PartName="${part}" ContentType="${ct}"/>`;
}

export function buildPptx(pages: readonly DeckPage[], skin: PptSkin): Buffer {
  const files: { name: string; data: Buffer }[] = [];
  const put = (name: string, text: string) => files.push({ name, data: Buffer.from(text, 'utf8') });
  const overrides = [
    '/ppt/presentation.xml',
    '/ppt/slideMasters/slideMaster1.xml',
    '/ppt/slideLayouts/slideLayout1.xml',
    '/ppt/theme/theme1.xml',
  ];
  const presRels: (readonly [string, string, string])[] = [
    ['rId1', `${NS_R}/slideMaster`, 'slideMasters/slideMaster1.xml'],
  ];
  const sldIds: string[] = [];
  pages.forEach((page, i) => {
    const no = i + 1;
    put(`ppt/slides/slide${no}.xml`, slideXml(page, i, pages.length, skin));
    put(
      `ppt/slides/_rels/slide${no}.xml.rels`,
      rels([['rId1', `${NS_R}/slideLayout`, '../slideLayouts/slideLayout1.xml']]),
    );
    overrides.push(`/ppt/slides/slide${no}.xml`);
    presRels.push([`rId${no + 1}`, `${NS_R}/slide`, `slides/slide${no}.xml`]);
    sldIds.push(`<p:sldId id="${256 + i}" r:id="rId${no + 1}"/>`);
  });
  put(
    '[Content_Types].xml',
    `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${overrides.map(contentType).join('')}</Types>`,
  );
  put('_rels/.rels', rels([['rId1', `${NS_R}/officeDocument`, 'ppt/presentation.xml']]));
  put(
    'ppt/presentation.xml',
    `${XML}<p:presentation xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${sldIds.join('')}</p:sldIdLst><p:sldSz cx="${emu(SLIDE_W)}" cy="${emu(SLIDE_H)}" type="screen16x9"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`,
  );
  put('ppt/_rels/presentation.xml.rels', rels(presRels));
  put('ppt/slideMasters/slideMaster1.xml', MASTER);
  put(
    'ppt/slideMasters/_rels/slideMaster1.xml.rels',
    rels([
      ['rId1', `${NS_R}/slideLayout`, '../slideLayouts/slideLayout1.xml'],
      ['rId2', `${NS_R}/theme`, '../theme/theme1.xml'],
    ]),
  );
  put('ppt/slideLayouts/slideLayout1.xml', LAYOUT);
  put(
    'ppt/slideLayouts/_rels/slideLayout1.xml.rels',
    rels([['rId1', `${NS_R}/slideMaster`, '../slideMasters/slideMaster1.xml']]),
  );
  put('ppt/theme/theme1.xml', THEME);
  return buildZip(files);
}
