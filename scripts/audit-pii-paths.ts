// Read-only static audit. Lists whether Q&A, organize, and PPT model calls
// pass user text through maskPiiPlaceholders. Does not write source files.
//
//   node --experimental-strip-types --experimental-detect-module scripts/audit-pii-paths.ts
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export interface AuditRow {
  path: "qa" | "organize" | "ppt";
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

const PATH_ORDER = { qa: 0, organize: 1, ppt: 2 } as const;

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

/** If i is a comment, string, or template, return the index after it. Otherwise return i. */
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
