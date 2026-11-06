// Read-only static audit. Lists whether Q&A, organize, and PPT model calls
// pass user text through maskPiiPlaceholders, and whether embedder.embed
// arguments do too. Does not write source files.
//
//   node --experimental-strip-types --experimental-detect-module scripts/audit-pii-paths.ts
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export interface AuditRow {
  path: "qa" | "organize" | "ppt" | "embed";
  fn: string;
  modelCall: string;
  redaction: string;
  through: "yes" | "partial" | "no" | "n/a";
  note: string;
}

interface SrcFile {
  rel: string;
  text: string;
}

interface FnSpan {
  name: string;
  start: number;
  bodyStart: number;
  bodyEnd: number;
}

const TAINT_PROPS = new Set([
  "content",
  "content_md",
  "extracted_text",
  "title",
  "question",
  "audience",
  "book_title",
  "jd_text",
  "self_intro",
  "focus_chapters",
]);

const USER_BINDINGS = new Set([
  "text",
  "content",
  "notes",
  "promptContent",
  "fileText",
  "body",
  "title",
  "raw",
]);

const PATH_ORDER = { qa: 0, organize: 1, ppt: 2, embed: 3 } as const;

function isIdentPart(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z0-9_$]/.test(ch);
}

function isWordAt(src: string, i: number, word: string): boolean {
  if (!src.startsWith(word, i)) return false;
  return !isIdentPart(src[i - 1]) && !isIdentPart(src[i + word.length]);
}

function skipQuoted(src: string, i: number): number {
  const q = src[i]!;
  i += 1;
  while (i < src.length) {
    if (src[i] === "\\") {
      i += 2;
      continue;
    }
    if (src[i] === q) return i + 1;
    i += 1;
  }
  return i;
}

function matchPair(
  src: string,
  openAt: number,
  open: string,
  close: string,
): number {
  let depth = 0;
  let i = openAt;
  while (i < src.length) {
    const jumped = skipNonCode(src, i);
    if (jumped !== i) {
      i = jumped;
      continue;
    }
    if (src[i] === open) depth += 1;
    else if (src[i] === close) {
      depth -= 1;
      if (depth === 0) return i;
    }
    i += 1;
  }
  return Math.max(openAt, src.length - 1);
}

function skipTemplate(src: string, i: number): number {
  i += 1;
  while (i < src.length) {
    if (src[i] === "\\") {
      i += 2;
      continue;
    }
    if (src[i] === "`") return i + 1;
    if (src[i] === "$" && src[i + 1] === "{") {
      i = matchPair(src, i + 1, "{", "}") + 1;
      continue;
    }
    i += 1;
  }
  return i;
}

function regexLikely(src: string, i: number): boolean {
  const prev = prevNonSpace(src, i);
  if (prev === "") return true;
  if ("([{:;,=!&|?+~^>".includes(prev)) return true;
  if (!isIdentPart(prev)) return false;
  let j = i - 1;
  while (j >= 0 && (src[j] === " " || src[j] === "\t" || src[j] === "\n" || src[j] === "\r"))
    j -= 1;
  const end = j + 1;
  while (j >= 0 && isIdentPart(src[j]!)) j -= 1;
  const word = src.slice(j + 1, end);
  return /^(?:return|throw|case|typeof|void|delete|await|in|of|yield|else)$/.test(word);
}

function skipRegex(src: string, i: number): number {
  i += 1;
  let cls = false;
  while (i < src.length) {
    if (src[i] === "\\") {
      i += 2;
      continue;
    }
    if (src[i] === "[" && !cls) cls = true;
    else if (src[i] === "]" && cls) cls = false;
    else if (src[i] === "/" && !cls) {
      i += 1;
      while (i < src.length && /[dgimsuy]/i.test(src[i]!)) i += 1;
      return i;
    } else if (src[i] === "\n") return i;
    i += 1;
  }
  return i;
}

/** If i is a comment, string, template, or regex, return the index after it. Otherwise return i. */
function skipNonCode(src: string, i: number): number {
  const c = src[i];
  const n = src[i + 1];
  if (c === "/" && n === "/") {
    while (i < src.length && src[i] !== "\n") i += 1;
    return i;
  }
  if (c === "/" && n === "*") {
    i += 2;
    while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) i += 1;
    return Math.min(src.length, i + 2);
  }
  if (c === "/" && regexLikely(src, i)) return skipRegex(src, i);
  if (c === "'" || c === '"') return skipQuoted(src, i);
  if (c === "`") return skipTemplate(src, i);
  return i;
}

function skipWs(src: string, i: number): number {
  let j = i;
  while (j < src.length) {
    const c = src[j];
    const n = src[j + 1];
    if (c === "/" && n === "/") {
      while (j < src.length && src[j] !== "\n") j += 1;
      continue;
    }
    if (c === "/" && n === "*") {
      j += 2;
      while (j < src.length && !(src[j] === "*" && src[j + 1] === "/")) j += 1;
      j = Math.min(src.length, j + 2);
      continue;
    }
    if (c !== " " && c !== "\t" && c !== "\n" && c !== "\r") break;
    j += 1;
  }
  return j;
}

function skipIdent(src: string, i: number): number {
  let j = i + 1;
  while (isIdentPart(src[j])) j += 1;
  return j;
}

function prevNonSpace(src: string, i: number): string {
  let j = i - 1;
  while (j >= 0) {
    const ch = src[j]!;
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      j -= 1;
      continue;
    }
    if (ch === "/" && src[j - 1] === "*") {
      j -= 2;
      while (j >= 0 && !(src[j] === "/" && src[j + 1] === "*")) j -= 1;
      j -= 1;
      continue;
    }
    return ch;
  }
  return "";
}

function lineAt(src: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < src.length; i += 1)
    if (src[i] === "\n") line += 1;
  return line;
}

function findBodyBrace(src: string, i: number): number {
  while (i < src.length) {
    i = skipWs(src, i);
    const jumped = skipNonCode(src, i);
    if (jumped !== i) {
      i = jumped;
      continue;
    }
    if (src[i] === "{") {
      const prev = prevNonSpace(src, i);
      if (
        prev === ")" ||
        prev === ">" ||
        prev === "]" ||
        prev === "}" ||
        isIdentPart(prev)
      )
        return i;
      i = matchPair(src, i, "{", "}") + 1;
      continue;
    }
    if (i >= src.length) break;
    i += 1;
  }
  return -1;
}

function parseFunction(src: string, at: number): FnSpan | null {
  let i = skipWs(src, at + "function".length);
  let name = "(anonymous)";
  if (isIdentPart(src[i]) && !/\d/.test(src[i]!)) {
    const end = skipIdent(src, i);
    name = src.slice(i, end);
    i = skipWs(src, end);
  }
  if (src[i] === "<") i = skipWs(src, matchPair(src, i, "<", ">") + 1);
  if (src[i] !== "(") return null;
  i = skipWs(src, matchPair(src, i, "(", ")") + 1);
  const bodyStart = findBodyBrace(src, i);
  if (bodyStart < 0) return null;
  return {
    name,
    start: at,
    bodyStart,
    bodyEnd: matchPair(src, bodyStart, "{", "}"),
  };
}

function findFunctions(src: string): FnSpan[] {
  const out: FnSpan[] = [];
  let i = 0;
  while (i < src.length) {
    const jumped = skipNonCode(src, i);
    if (jumped !== i) {
      i = jumped;
      continue;
    }
    if (isWordAt(src, i, "function")) {
      const fn = parseFunction(src, i);
      if (fn) {
        out.push(fn);
        i = fn.bodyStart + 1;
        continue;
      }
    }
    i += 1;
  }
  return out;
}

function nestedOf(fn: FnSpan, all: FnSpan[]): FnSpan[] {
  return all.filter(
    (other) => other.start > fn.bodyStart && other.bodyEnd < fn.bodyEnd,
  );
}

function inNested(index: number, nested: FnSpan[]): FnSpan | undefined {
  return nested.find((fn) => index >= fn.start && index <= fn.bodyEnd);
}

function isTainted(expr: string, tainted: Set<string>): boolean {
  let i = 0;
  while (i < expr.length) {
    const jumped = skipNonCode(expr, i);
    if (jumped !== i) {
      if (expr[i] === "`") {
        if (templateTainted(expr, i, tainted)) return true;
      }
      i = jumped;
      continue;
    }
    if (isWordAt(expr, i, "maskPiiPlaceholders")) {
      const k = skipWs(expr, i + "maskPiiPlaceholders".length);
      if (expr[k] === "(") {
        i = matchPair(expr, k, "(", ")") + 1;
        continue;
      }
    }
    if (expr[i] === ".") {
      const k = skipWs(expr, i + 1);
      if (isIdentPart(expr[k]) && !/\d/.test(expr[k]!)) {
        const end = skipIdent(expr, k);
        if (TAINT_PROPS.has(expr.slice(k, end))) return true;
        i = end;
        continue;
      }
    }
    if (isIdentPart(expr[i]) && !/\d/.test(expr[i]!)) {
      const end = skipIdent(expr, i);
      const name = expr.slice(i, end);
      if (prevNonSpace(expr, i) !== "." && tainted.has(name)) {
        const k = skipWs(expr, end);
        if (expr.startsWith(".map", k)) {
          const p = skipWs(expr, k + ".map".length);
          if (expr[p] === "(") {
            const close = matchPair(expr, p, "(", ")");
            if (expr.slice(p + 1, close).includes("maskPiiPlaceholders")) {
              i = close + 1;
              continue;
            }
          }
        }
        return true;
      }
      i = end;
      continue;
    }
    i += 1;
  }
  return false;
}

function templateTainted(
  src: string,
  i: number,
  tainted: Set<string>,
): boolean {
  i += 1;
  while (i < src.length) {
    if (src[i] === "\\") {
      i += 2;
      continue;
    }
    if (src[i] === "`") return false;
    if (src[i] === "$" && src[i + 1] === "{") {
      const close = matchPair(src, i + 1, "{", "}");
      if (isTainted(src.slice(i + 2, close), tainted)) return true;
      i = close + 1;
      continue;
    }
    i += 1;
  }
  return false;
}

function readUntil(
  src: string,
  i: number,
  stop: (ch: string, depth: number) => boolean,
): number {
  let paren = 0;
  let brace = 0;
  let bracket = 0;
  while (i < src.length) {
    const jumped = skipNonCode(src, i);
    if (jumped !== i) {
      i = jumped;
      continue;
    }
    const ch = src[i]!;
    const depth = paren + brace + bracket;
    if (depth === 0 && stop(ch, depth)) return i;
    if (ch === "(") paren += 1;
    else if (ch === ")") {
      if (paren === 0) return i;
      paren -= 1;
    } else if (ch === "{") brace += 1;
    else if (ch === "}") {
      if (brace === 0 && paren === 0 && bracket === 0) return i;
      brace -= 1;
    } else if (ch === "[") bracket += 1;
    else if (ch === "]") {
      if (bracket === 0) return i;
      bracket -= 1;
    }
    i += 1;
  }
  return i;
}

function skipType(src: string, i: number): number {
  let angle = 0;
  let paren = 0;
  let brace = 0;
  let bracket = 0;
  while (i < src.length) {
    const jumped = skipNonCode(src, i);
    if (jumped !== i) {
      i = jumped;
      continue;
    }
    const ch = src[i]!;
    if (ch === "=" && angle + paren + brace + bracket === 0) return i;
    if (ch === "<") angle += 1;
    else if (ch === ">" && src[i - 1] !== "=") angle = Math.max(0, angle - 1);
    else if (ch === "(") paren += 1;
    else if (ch === ")") paren -= 1;
    else if (ch === "{") brace += 1;
    else if (ch === "}") brace -= 1;
    else if (ch === "[") bracket += 1;
    else if (ch === "]") bracket -= 1;
    else if (ch === ";" && angle + paren + brace + bracket === 0) return i;
    i += 1;
  }
  return i;
}

function bindingNames(fragment: string): string[] {
  const names: string[] = [];
  let i = 0;
  while (i < fragment.length) {
    const jumped = skipNonCode(fragment, i);
    if (jumped !== i) {
      i = jumped;
      continue;
    }
    if (isIdentPart(fragment[i]) && !/\d/.test(fragment[i]!)) {
      const end = skipIdent(fragment, i);
      const name = fragment.slice(i, end);
      if (name !== "const" && name !== "let" && name !== "var")
        names.push(name);
      i = end;
      continue;
    }
    i += 1;
  }
  return names;
}

function isLiteralish(expr: string): boolean {
  const t = expr.trim();
  if (
    t === "''" ||
    t === '""' ||
    t === "``" ||
    t === "[]" ||
    t === "null" ||
    t === "undefined"
  )
    return true;
  return /^['"][^'"]*['"]$/.test(t) || /^-?\d/.test(t);
}

function isOpaqueCall(expr: string): boolean {
  const t = expr.trim().replace(/^await\s+/, "");
  return /^(?:[A-Za-z_$][\w$]*\.)*[A-Za-z_$][\w$]*\s*\(/.test(t);
}

function remember(name: string, expr: string, tainted: Set<string>): void {
  const sanitized = /^\s*(?:await\s+)?maskPiiPlaceholders\s*\(/.test(expr);
  if (
    isTainted(expr, tainted) ||
    (USER_BINDINGS.has(name) &&
      !sanitized &&
      !isLiteralish(expr) &&
      isOpaqueCall(expr))
  ) {
    tainted.add(name);
  }
}

interface Slot {
  index: number;
  expr: string;
  unmasked: boolean;
}

function collectMasks(
  src: string,
  from: number,
  to: number,
  masks: number[],
): void {
  let i = from;
  while (i < to) {
    const jumped = skipNonCode(src, i);
    if (jumped !== i) {
      if (src[i] === "`") collectMasksInTemplate(src, i, masks);
      i = jumped;
      continue;
    }
    if (isWordAt(src, i, "maskPiiPlaceholders")) masks.push(i);
    i += 1;
  }
}

function collectMasksInTemplate(src: string, i: number, masks: number[]): void {
  i += 1;
  while (i < src.length) {
    if (src[i] === "\\") {
      i += 2;
      continue;
    }
    if (src[i] === "`") return;
    if (src[i] === "$" && src[i + 1] === "{") {
      const close = matchPair(src, i + 1, "{", "}");
      collectMasks(src, i + 2, close, masks);
      i = close + 1;
      continue;
    }
    i += 1;
  }
}

function scanTemplateRange(
  src: string,
  i: number,
  tainted: Set<string>,
  masks: number[],
  slots: Slot[],
): void {
  i += 1;
  while (i < src.length) {
    if (src[i] === "\\") {
      i += 2;
      continue;
    }
    if (src[i] === "`") return;
    if (src[i] === "$" && src[i + 1] === "{") {
      const close = matchPair(src, i + 1, "{", "}");
      scanRange(src, i + 2, close, tainted, masks, slots);
      i = close + 1;
      continue;
    }
    i += 1;
  }
}

function scanRange(
  src: string,
  from: number,
  to: number,
  tainted: Set<string>,
  masks: number[],
  slots: Slot[],
): void {
  let i = from;
  while (i < to) {
    const jumped = skipNonCode(src, i);
    if (jumped !== i) {
      if (src[i] === "`") scanTemplateRange(src, i, tainted, masks, slots);
      i = jumped;
      continue;
    }
    if (isIdentPart(src[i]) && !/\d/.test(src[i]!)) {
      const end = skipIdent(src, i);
      const name = src.slice(i, end);
      const k = skipWs(src, end);
      if (
        name === "content" &&
        src[k] === ":" &&
        (prevNonSpace(src, i) === "{" || prevNonSpace(src, i) === ",")
      ) {
        const exprStart = skipWs(src, k + 1);
        const exprEnd = readUntil(
          src,
          exprStart,
          (ch) => ch === "," || ch === "}",
        );
        const expr = src.slice(exprStart, exprEnd);
        collectMasks(src, exprStart, exprEnd, masks);
        slots.push({ index: i, expr, unmasked: isTainted(expr, tainted) });
        i = exprEnd;
        continue;
      }
      if (name === "maskPiiPlaceholders" && src[k] === "(") masks.push(i);
      i = end;
      continue;
    }
    i += 1;
  }
}

function analyzeBody(
  src: string,
  fn: FnSpan,
  all: FnSpan[],
  callAt: number,
): { masks: number[]; slots: Slot[] } {
  const nested = nestedOf(fn, all);
  const tainted = new Set<string>();
  const masks: number[] = [];
  const slots: Slot[] = [];
  let i = fn.bodyStart + 1;
  while (i < callAt) {
    const nest = inNested(i, nested);
    if (nest) {
      i = nest.bodyEnd + 1;
      continue;
    }
    const jumped = skipNonCode(src, i);
    if (jumped !== i) {
      i = jumped;
      continue;
    }
    if (
      isWordAt(src, i, "const") ||
      isWordAt(src, i, "let") ||
      isWordAt(src, i, "var")
    ) {
      const parsed = parseDecl(src, i);
      if (parsed) {
        scanRange(src, parsed.exprStart, parsed.end, tainted, masks, slots);
        for (const name of parsed.names) remember(name, parsed.expr, tainted);
        i = parsed.end;
        continue;
      }
    }
    if (isIdentPart(src[i]) && !/\d/.test(src[i]!)) {
      const end = skipIdent(src, i);
      const name = src.slice(i, end);
      const k = skipWs(src, end);
      if (src.startsWith(".push", k)) {
        const p = skipWs(src, k + ".push".length);
        if (src[p] === "(") {
          const close = matchPair(src, p, "(", ")");
          collectMasks(src, p + 1, close, masks);
          if (isTainted(src.slice(p + 1, close), tainted)) tainted.add(name);
          i = close + 1;
          continue;
        }
      }
      if (src[k] === "=" && src[k + 1] !== "=" && src[k + 1] !== ">") {
        const exprStart = skipWs(src, k + 1);
        const exprEnd = readUntil(src, exprStart, (ch) => ch === ";");
        scanRange(src, exprStart, exprEnd, tainted, masks, slots);
        remember(name, src.slice(exprStart, exprEnd), tainted);
        i = exprEnd;
        continue;
      }
      if (name === "content" && src[k] === ":") {
        const prev = prevNonSpace(src, i);
        if (prev === "{" || prev === ",") {
          const exprStart = skipWs(src, k + 1);
          const exprEnd = readUntil(
            src,
            exprStart,
            (ch) => ch === "," || ch === "}",
          );
          const expr = src.slice(exprStart, exprEnd);
          collectMasks(src, exprStart, exprEnd, masks);
          slots.push({ index: i, expr, unmasked: isTainted(expr, tainted) });
          i = exprEnd;
          continue;
        }
      }
      if (name === "maskPiiPlaceholders" && src[k] === "(") {
        masks.push(i);
        i = matchPair(src, k, "(", ")") + 1;
        continue;
      }
      i = end;
      continue;
    }
    i += 1;
  }
  return { masks, slots };
}

function parseDecl(
  src: string,
  at: number,
): {
  names: string[];
  expr: string;
  exprStart: number;
  end: number;
} | null {
  let i = skipWs(src, skipIdent(src, at));
  let names: string[] = [];
  if (src[i] === "{" || src[i] === "[") {
    const open = src[i]!;
    const close = open === "{" ? "}" : "]";
    const end = matchPair(src, i, open, close);
    names = bindingNames(src.slice(i + 1, end));
    i = end + 1;
  } else if (isIdentPart(src[i]) && !/\d/.test(src[i]!)) {
    const end = skipIdent(src, i);
    names = [src.slice(i, end)];
    i = end;
  } else return null;
  i = skipWs(src, i);
  if (src[i] === ":") i = skipType(src, i + 1);
  i = skipWs(src, i);
  if (src[i] !== "=") return null;
  const exprStart = skipWs(src, i + 1);
  const exprEnd = readUntil(src, exprStart, (ch) => ch === ";");
  return {
    names,
    expr: src.slice(exprStart, exprEnd),
    exprStart,
    end: exprEnd,
  };
}

const SANITIZED_KEYWORDS = new Set([
  "as",
  "await",
  "false",
  "in",
  "null",
  "of",
  "true",
  "typeof",
  "undefined",
  "void",
]);

function templateSanitized(
  src: string,
  i: number,
  sanitized: Set<string>,
): boolean {
  i += 1;
  while (i < src.length) {
    if (src[i] === "\\") {
      i += 2;
      continue;
    }
    if (src[i] === "`") return true;
    if (src[i] === "$" && src[i + 1] === "{") {
      const close = matchPair(src, i + 1, "{", "}");
      if (!isSanitizedExpr(src.slice(i + 2, close), sanitized)) return false;
      i = close + 1;
      continue;
    }
    i += 1;
  }
  return true;
}

/** True when every dynamic text is a literal, a sanitized binding, or inside maskPiiPlaceholders. */
function isSanitizedExpr(expr: string, sanitized: Set<string>): boolean {
  let i = 0;
  while (i < expr.length) {
    const jumped = skipNonCode(expr, i);
    if (jumped !== i) {
      if (expr[i] === "`" && !templateSanitized(expr, i, sanitized)) return false;
      i = jumped;
      continue;
    }
    if (isWordAt(expr, i, "maskPiiPlaceholders")) {
      const k = skipWs(expr, i + "maskPiiPlaceholders".length);
      if (expr[k] === "(") {
        i = matchPair(expr, k, "(", ")") + 1;
        continue;
      }
    }
    if (isIdentPart(expr[i]) && !/\d/.test(expr[i]!)) {
      const end = skipIdent(expr, i);
      const name = expr.slice(i, end);
      const prev = prevNonSpace(expr, i);
      if (prev === "." || (!SANITIZED_KEYWORDS.has(name) && !sanitized.has(name)))
        return false;
      i = end;
      continue;
    }
    i += 1;
  }
  return true;
}

function bindingsBefore(
  src: string,
  fn: FnSpan,
  all: FnSpan[],
  callAt: number,
  sanitized: Set<string>,
  masks: number[],
): void {
  const nested = nestedOf(fn, all);
  let i = fn.bodyStart + 1;
  while (i < callAt) {
    const nest = inNested(i, nested);
    if (nest) {
      i = nest.bodyEnd + 1;
      continue;
    }
    const jumped = skipNonCode(src, i);
    if (jumped !== i) {
      i = jumped;
      continue;
    }
    if (
      isWordAt(src, i, "const") ||
      isWordAt(src, i, "let") ||
      isWordAt(src, i, "var")
    ) {
      const parsed = parseDecl(src, i);
      if (parsed) {
        if (parsed.exprStart < callAt) {
          collectMasks(src, parsed.exprStart, Math.min(parsed.end, callAt), masks);
          if (isSanitizedExpr(parsed.expr, sanitized)) {
            for (const name of parsed.names) sanitized.add(name);
          } else {
            for (const name of parsed.names) sanitized.delete(name);
          }
        }
        i = Math.min(parsed.end, callAt);
        continue;
      }
    }
    if (isIdentPart(src[i]) && !/\d/.test(src[i]!)) {
      const end = skipIdent(src, i);
      const name = src.slice(i, end);
      const k = skipWs(src, end);
      if (src[k] === "=" && src[k + 1] !== "=" && src[k + 1] !== ">") {
        const exprStart = skipWs(src, k + 1);
        const exprEnd = readUntil(src, exprStart, (ch) => ch === ";");
        if (exprStart < callAt) {
          collectMasks(src, exprStart, Math.min(exprEnd, callAt), masks);
          if (isSanitizedExpr(src.slice(exprStart, exprEnd), sanitized))
            sanitized.add(name);
          else sanitized.delete(name);
        }
        i = Math.min(exprEnd, callAt);
        continue;
      }
      i = end;
      continue;
    }
    i += 1;
  }
}

function embedCalls(src: string, fn: FnSpan, all: FnSpan[]): number[] {
  const calls: number[] = [];
  const nested = nestedOf(fn, all);
  let i = fn.bodyStart + 1;
  while (i < fn.bodyEnd) {
    const nest = inNested(i, nested);
    if (nest) {
      i = nest.bodyEnd + 1;
      continue;
    }
    const jumped = skipNonCode(src, i);
    if (jumped !== i) {
      i = jumped;
      continue;
    }
    if (src.startsWith(".embedder.embed", i)) {
      const k = skipWs(src, i + ".embedder.embed".length);
      if (src[k] === "(") calls.push(i);
    }
    i += 1;
  }
  return calls;
}

function firstArg(src: string, openParen: number): { start: number; end: number } {
  const start = skipWs(src, openParen + 1);
  const end = readUntil(src, start, (ch) => ch === "," || ch === ")");
  return { start, end };
}

function embedRowFor(file: SrcFile, fn: FnSpan, all: FnSpan[]): AuditRow | null {
  const calls = embedCalls(file.text, fn, all);
  if (!calls.length) return null;
  const masks: number[] = [];
  let through: "yes" | "no" = "yes";
  let cited = calls[0]!;
  for (const callAt of calls) {
    const sanitized = new Set<string>();
    const local: number[] = [];
    bindingsBefore(file.text, fn, all, callAt, sanitized, local);
    const paren = skipWs(file.text, callAt + ".embedder.embed".length);
    const arg = firstArg(file.text, paren);
    collectMasks(file.text, arg.start, arg.end, local);
    masks.push(...local);
    if (!isSanitizedExpr(file.text.slice(arg.start, arg.end), sanitized)) {
      through = "no";
      cited = callAt;
      break;
    }
  }
  const redaction = [
    ...new Set(masks.map((at) => cite(file.rel, file.text, at))),
  ].join(", ");
  const where = cite(file.rel, file.text, cited);
  const note =
    through === "yes"
      ? "embed 入参只由字面量或 maskPiiPlaceholders 的结果组成。"
      : `embedder.embed 的入参没有包进 maskPiiPlaceholders：${where}。`;
  return {
    path: "embed",
    fn: fn.name,
    modelCall: cite(file.rel, file.text, cited),
    redaction: redaction || "—",
    through,
    note,
  };
}

function kindOf(rel: string): "qa" | "organize" | "ppt" | null {
  const norm = rel.replaceAll("\\", "/");
  if (norm.endsWith("web/src/server/kb/services/messages.ts")) return "qa";
  if (norm.endsWith("web/src/server/kb/services/organize.ts"))
    return "organize";
  if (norm.includes("web/src/server/ppt/")) return "ppt";
  return null;
}

function cite(rel: string, src: string, index: number): string {
  return `${rel}:${lineAt(src, index)}`;
}

function hasScene(src: string, scene: string): boolean {
  let i = 0;
  const needle = scene;
  while (i < src.length) {
    const jumped = skipNonCode(src, i);
    if (jumped !== i) {
      i = jumped;
      continue;
    }
    if (src.startsWith(needle, i)) return true;
    i += 1;
  }
  return false;
}

function rowFor(file: SrcFile, fn: FnSpan, all: FnSpan[]): AuditRow | null {
  const kind = kindOf(file.rel);
  if (!kind) return null;
  const calls: number[] = [];
  let i = fn.bodyStart + 1;
  const nested = nestedOf(fn, all);
  while (i < fn.bodyEnd) {
    const nest = inNested(i, nested);
    if (nest) {
      i = nest.bodyEnd + 1;
      continue;
    }
    const jumped = skipNonCode(file.text, i);
    if (jumped !== i) {
      i = jumped;
      continue;
    }
    if (
      file.text.startsWith(".llm.chat", i) ||
      file.text.startsWith(".llm.stream", i)
    ) {
      const k = skipWs(
        file.text,
        i + (file.text.startsWith(".llm.chat", i) ? 9 : 11),
      );
      if (file.text[k] === "(") calls.push(i);
    }
    i += 1;
  }
  if (!calls.length) return null;
  const callAt = calls[0]!;
  const { masks, slots } = analyzeBody(file.text, fn, all, callAt);
  const unmasked = slots.filter((slot) => slot.unmasked);
  const through =
    masks.length === 0 ? "no" : unmasked.length ? "partial" : "yes";
  let note = "";
  if (through === "yes")
    note = "content 均为字面量，或只由 maskPiiPlaceholders 的结果组成。";
  else if (through === "partial") {
    const where = unmasked
      .map((slot) => cite(file.rel, file.text, slot.index))
      .join("、");
    note = `有 content 未包进 maskPiiPlaceholders：${where}。`;
    if (unmasked.some((slot) => slot.expr.includes("m.content")))
      note += "该处否分支把 assistant 正文原样放入 messages。";
  } else note = "模型调用前没有 maskPiiPlaceholders。";
  if (
    kind === "qa" &&
    hasScene(file.text.slice(fn.bodyStart, fn.bodyEnd), "scene: conv.type")
  )
    note += "scene 使用 conv.type，chat、qa、reading 共用此函数。";
  const redaction = [
    ...new Set(masks.map((at) => cite(file.rel, file.text, at))),
  ].join(", ");
  return {
    path: kind,
    fn: fn.name,
    modelCall: cite(file.rel, file.text, callAt),
    redaction: redaction || "—",
    through,
    note,
  };
}

function naRows(files: SrcFile[], rows: AuditRow[]): AuditRow[] {
  const extra: AuditRow[] = [];
  for (const file of files) {
    if (kindOf(file.rel) !== "ppt") continue;
    for (const fn of findFunctions(file.text)) {
      if (fn.name !== "generatePpt" && fn.name !== "generatePptFromRepo")
        continue;
      if (rows.some((row) => row.fn === fn.name)) continue;
      extra.push({
        path: "ppt",
        fn: fn.name,
        modelCall: "—",
        redaction: "—",
        through: "n/a",
        note: `${cite(file.rel, file.text, fn.start)} 没有 llm.chat 或 llm.stream。`,
      });
    }
  }
  const scene = files.some(
    (file) =>
      hasScene(file.text, "scene: 'ppt_content'") ||
      hasScene(file.text, 'scene: "ppt_content"'),
  );
  if (!scene) {
    extra.push({
      path: "ppt",
      fn: "ppt_content",
      modelCall: "—",
      redaction: "—",
      through: "n/a",
      note: "web/src 里没有 scene: 'ppt_content' 的模型请求。",
    });
  }
  return extra;
}

export function auditSources(files: SrcFile[]): AuditRow[] {
  const rows: AuditRow[] = [];
  for (const file of files) {
    const fns = findFunctions(file.text);
    for (const fn of fns) {
      const row = rowFor(file, fn, fns);
      if (row) rows.push(row);
      const embed = embedRowFor(file, fn, fns);
      if (embed) rows.push(embed);
    }
  }
  rows.push(...naRows(files, rows));
  rows.sort(
    (a, b) =>
      PATH_ORDER[a.path] - PATH_ORDER[b.path] || a.fn.localeCompare(b.fn),
  );
  return rows;
}

function walkTs(dir: string, out: string[]): void {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === "node_modules" || ent.name === ".next") continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walkTs(full, out);
    else if (ent.name.endsWith(".ts") || ent.name.endsWith(".tsx"))
      out.push(full);
  }
}

export function auditPiiPaths(repoRoot: string): AuditRow[] {
  const srcRoot = path.join(repoRoot, "web", "src");
  const files: string[] = [];
  walkTs(srcRoot, files);
  return auditSources(
    files.map((full) => ({
      rel: path.relative(repoRoot, full).split(path.sep).join("/"),
      text: fs.readFileSync(full, "utf8"),
    })),
  );
}

export function formatAuditTable(rows: AuditRow[]): string {
  const lines = [
    "# L4 PII 路径审计",
    "",
    "只读。不改源码，不调用模型。脱敏函数是 web/src/server/resume/redact.ts 的 maskPiiPlaceholders。llm.chat / llm.stream 与 embedder.embed 都列在下面。",
    "",
    "| 路径 | 函数 | 模型调用 | 脱敏调用 | 是否经过 | 说明 |",
    "|---|---|---|---|---|---|",
    ...rows.map(
      (row) =>
        `| ${row.path} | ${row.fn} | ${row.modelCall} | ${row.redaction} | ${row.through} | ${row.note} |`,
    ),
    "",
  ];
  return lines.join("\n");
}

function isDirectRun(): boolean {
  const arg = process.argv[1];
  if (!arg) return false;
  return path.resolve(arg) === path.resolve(fileURLToPath(import.meta.url));
}

if (isDirectRun()) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  process.stdout.write(formatAuditTable(auditPiiPaths(root)));
}
