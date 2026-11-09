'use strict';
/** 本进程只允许已确认的本机端口。拦下的地址只含 host:port。 */
// prettier-ignore
// eslint-disable-next-line @typescript-eslint/no-require-imports -- NODE_OPTIONS preload is CJS
const http = require('node:http'), https = require('node:https'), { URL } = require('node:url');
const HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);
const PORTS = new Set((process.env.PREP_ALLOW_PORTS || '').split(',').map((s) => s.trim()).filter(Boolean));
// prettier-ignore
function check(raw) {
  let url;
  try { url = new URL(raw); } catch { throw new Error('prep-net-guard: url unparsed'); }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const port = url.port || (url.protocol === 'https:' ? '443' : '80');
  if (!HOSTS.has(host) || !PORTS.has(port)) throw new Error(`prep-net-guard: blocked ${host}:${port}`);
}
// prettier-ignore
function targetOf(input) {
  if (typeof input === 'string' || input instanceof URL) return String(input);
  if (!input || typeof input !== 'object' || typeof input.socketPath === 'string') return null;
  if (typeof input.href === 'string') return input.href;
  if (typeof input.url === 'string') return input.url;
  const host = input.hostname || input.host;
  if (typeof host !== 'string') return null;
  const port = input.port || (String(input.protocol || '').includes('https') ? '443' : '80');
  return `http://${String(host).replace(/:\d+$/, '')}:${port}/`;
}
// prettier-ignore
function wrap(mod, name) {
  const orig = mod[name];
  mod[name] = function (...args) { const raw = targetOf(args[0]); if (raw) check(raw); return orig.apply(this, args); };
}
wrap(http, 'request');
wrap(http, 'get');
wrap(https, 'request');
wrap(https, 'get');
const origFetch = globalThis.fetch;
// prettier-ignore
if (typeof origFetch === 'function') {
  globalThis.fetch = function (input, init) {
    const raw = typeof input === 'string' || input instanceof URL ? String(input) : targetOf(input);
    if (raw) check(raw);
    return origFetch.call(this, input, init);
  };
}
