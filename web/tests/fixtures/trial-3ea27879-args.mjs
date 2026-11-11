/** Arg parsing copied from trial.mjs at 3ea27879. Unknown flags, including --worker, are args errors. */
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const BLOCKED = new Set(['3000', '3100', '55321', '55322', '55324', '54329', '5432']);

export function parseArgs(argv) {
  let port = '3001';
  let fixture;
  let bridge = false;
  let stop = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') return { help: true };
    if (arg === '--bridge') { bridge = true; continue; }
    if (arg === '--stop') { stop = true; continue; }
    if (arg === '--port') { port = argv[(i += 1)] ?? ''; continue; }
    if (arg === '--fixture') { fixture = argv[(i += 1)] ?? ''; continue; }
    return { error: 'args' };
  }
  if (stop) return { stop: true };
  if (bridge && fixture !== undefined) return { error: 'args' };
  if (!/^\d+$/.test(port) || BLOCKED.has(port) || Number(port) > 65535) return { error: 'port' };
  return { port, fixture, bridge };
}

const entry = process.argv[1];
const isMain = Boolean(entry) && pathToFileURL(path.resolve(entry)).href === import.meta.url;
if (isMain) process.stdout.write(`${JSON.stringify(parseArgs(process.argv.slice(2)))}\n`);
