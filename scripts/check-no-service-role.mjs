#!/usr/bin/env node
/**
 * AC-G-6: scan a client bundle (default web/.next/static) for a service_role
 * JWT or key name, and for a direct *.supabase.co call.
 * A Storage signed-download URL (/storage/v1/object/sign/) is a full-page
 * navigation, not a direct call (PRD v2.7.11), unless fetch / XHR / WebSocket /
 * createClient sits immediately before that URL.
 * Hits print file:line and the process exits 1. No network.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const TEXT_EXT = new Set(['.js', '.mjs', '.cjs', '.css', '.map', '.html', '.json', '.txt', '.svg']);
const ROLE_RE = /"role"\s*:\s*"service_role"/;
const KEY_RE = /SUPABASE_SERVICE_ROLE|NEXT_PUBLIC_[A-Za-z0-9_]*SERVICE_ROLE|(?:^|[^A-Za-z0-9])service_role(?![A-Za-z0-9])/;
const HOST_RE = /(?:^|[^A-Za-z0-9-])((?:[A-Za-z0-9-]+\.)+supabase\.co)(?![A-Za-z0-9-])/g;
const JWT_RE = /(?:^|[^A-Za-z0-9_-])(eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})(?![A-Za-z0-9_-])/g;
const CALL_RE = /fetch\s*\(|XMLHttpRequest|WebSocket|createClient\s*\(/;
const SIGNED_PATH = '/storage/v1/object/sign/';

/** @param {string} segment */
function decodeB64Url(segment) {
  if (segment.length > 8000) return '';
  const pad = segment.length % 4 === 0 ? '' : '='.repeat(4 - (segment.length % 4));
  return Buffer.from(segment.replaceAll('-', '+').replaceAll('_', '/') + pad, 'base64').toString('utf8');
}

/** @param {string} line @param {number} hostStart @param {number} afterHost */
function signedNavigation(line, hostStart, afterHost) {
  let index = afterHost;
  if (line[index] === ':') {
    index += 1;
    const portStart = index;
    while (index < line.length && line.charCodeAt(index) >= 48 && line.charCodeAt(index) <= 57) index += 1;
    if (index === portStart) return false;
  }
  if (!line.startsWith(SIGNED_PATH, index)) return false;
  const windowStart = Math.max(0, hostStart - 160);
  return !CALL_RE.test(line.slice(windowStart, hostStart));
}

/** @param {string} line */
function supabaseCall(line) {
  for (const match of line.matchAll(new RegExp(HOST_RE))) {
    const host = match[1];
    if (!host) continue;
    const start = (match.index ?? 0) + match[0].indexOf(host);
    if (!signedNavigation(line, start, start + host.length)) return true;
  }
  return false;
}

/** @param {string} line */
function serviceRoleJwt(line) {
  for (const match of line.matchAll(new RegExp(JWT_RE))) {
    const payload = match[1]?.split('.')[1] ?? '';
    if (ROLE_RE.test(decodeB64Url(payload))) return true;
  }
  return false;
}

/**
 * @param {string} file
 * @param {string} text
 * @returns {{ file: string, line: number, rule: 'service-role-key' | 'service-role-jwt' | 'supabase-call' }[]}
 */
export function scanText(file, text) {
  /** @type {{ file: string, line: number, rule: 'service-role-key' | 'service-role-jwt' | 'supabase-call' }[]} */
  const hits = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    const lineNo = i + 1;
    if (KEY_RE.test(line)) hits.push({ file, line: lineNo, rule: 'service-role-key' });
    if (serviceRoleJwt(line)) hits.push({ file, line: lineNo, rule: 'service-role-jwt' });
    if (supabaseCall(line)) hits.push({ file, line: lineNo, rule: 'supabase-call' });
  }
  return hits;
}

/** @param {string} dir */
export function scanDir(dir) {
  /** @type {{ file: string, line: number, rule: 'service-role-key' | 'service-role-jwt' | 'supabase-call' }[]} */
  const hits = [];
  const walk = (current) => {
    for (const ent of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, ent.name);
      if (ent.isDirectory()) {
        walk(full);
        continue;
      }
      if (!ent.isFile() || !TEXT_EXT.has(path.extname(ent.name).toLowerCase())) continue;
      const rel = path.relative(dir, full).replaceAll('\\', '/');
      hits.push(...scanText(rel, fs.readFileSync(full, 'utf8')));
    }
  };
  walk(dir);
  hits.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.rule.localeCompare(b.rule));
  return hits;
}

function ranAsCli() {
  const entry = process.argv[1];
  return Boolean(entry) && pathToFileURL(path.resolve(entry)).href === import.meta.url;
}

function main() {
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const dir = process.argv[2] ? path.resolve(process.argv[2]) : path.join(repo, 'web', '.next', 'static');
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    process.stdout.write(`missing client bundle directory: ${dir}\n`);
    return 1;
  }
  const hits = scanDir(dir);
  if (hits.length > 0) {
    process.stdout.write(`service_role / supabase.co hits: ${hits.length}\n`);
    for (const hit of hits) process.stdout.write(`${hit.file}:${hit.line} ${hit.rule}\n`);
    return 1;
  }
  process.stdout.write('client bundle scan passed\n');
  return 0;
}

if (ranAsCli()) process.exit(main());
