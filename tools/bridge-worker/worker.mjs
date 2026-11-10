// 无窗口领取循环。日志只有 job_id 和 status。不写 payload、result，也不把子进程输出并进本日志。
import { spawn } from 'node:child_process';
import { appendFileSync, createWriteStream, mkdirSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_BUILD_BIN = 'C:\\Users\\pc\\.grok\\bin\\grok.exe';
export const DEFAULT_BUILD_ARGS = ['-p', '{prompt}', '--always-approve', '--cwd', '{cwd}'];
export const DEFAULT_WT_DIR = 'D:\\codeSpace\\BigModel\\laoji\\wt';
export const BUILD_SPAWN_OPTIONS = { windowsHide: true, detached: false, shell: false };
export const POLL_MIN_SECONDS = 5;
export const POLL_MAX_SECONDS = 15;
export const JOB_LIMIT_MS = 15 * 60 * 1000;
export const COMPLETE_MAX_ATTEMPTS = 5;
export const COMPLETE_LIMIT_MS = 5 * 60 * 1000;
export const DEFAULT_DEV_SLOTS = 6;

const PHONE = '(?<![\\dA-Za-z])(?:\\+?86[\\s-]?)?1[3-9]\\d(?:[\\s-]?\\d){8}(?![\\dA-Za-z])';
const EMAIL = '[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)+';
const IDCARD =
  '(?<![\\dA-Za-z])[1-9]\\d{5}(?:18|19|20)\\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\\d|3[01])\\d{3}[\\dXx](?![\\dA-Za-z])';
const STATUSES = new Set([
  'config',
  'idle',
  'slots_full',
  'slots_error',
  'network_error',
  'unauthorized',
  'claimed',
  'succeeded',
  'failed',
  'timeout',
  'rejected',
  'conflict',
  'claim_error',
  'give_up',
  'unknown',
]);

export function backoffSeconds(step) {
  return Math.min(POLL_MAX_SECONDS, POLL_MIN_SECONDS + Math.max(0, step));
}

export function resolveBuildArgs(env, prompt, cwd) {
  const raw = env.GROK_BUILD_ARGS;
  const template = raw == null || raw === '' ? DEFAULT_BUILD_ARGS : JSON.parse(raw);
  if (!Array.isArray(template) || template.some((part) => typeof part !== 'string')) {
    throw Object.assign(new Error('config'), { code: 'config' });
  }
  return template.map((part) => part.replaceAll('{prompt}', prompt).replaceAll('{cwd}', cwd));
}

export function countTasklistImages(text) {
  return String(text ?? '')
    .split(/\r?\n/)
    .filter((line) => line.split(',')[0]?.replaceAll('"', '').trim().toLowerCase() === 'grok.exe')
    .length;
}

function fold(value) {
  const raw = typeof value === 'string' ? value : JSON.stringify(value ?? null);
  return raw.normalize('NFKC').replace(/(?<=\d)[\s\-‐‑‒–—−]+(?=\d)/g, '');
}

function idChecksumOk(id) {
  const w = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
  const m = '10X98765432';
  let s = 0;
  for (let i = 0; i < 17; i += 1) s += Number(id[i]) * w[i];
  return m[s % 11] === id[17].toUpperCase();
}

/** 与入队同一套手机、邮箱、身份证规则。命中只返回类别，不返回原文。 */
export function findBridgePii(value) {
  const text = fold(value);
  if (new RegExp(PHONE).test(text)) return 'phone';
  if (new RegExp(EMAIL).test(text)) return 'email';
  const cards = text.match(new RegExp(IDCARD, 'g')) ?? [];
  return cards.some((card) => idChecksumOk(card)) ? 'idcard' : null;
}

export function safeJobId(id) {
  return typeof id === 'string' && /^[A-Za-z0-9-]{1,80}$/.test(id) ? id : null;
}

export function completeDelayMs(step, rand = Math.random()) {
  const unit = Number.isFinite(rand) ? Math.min(0.999, Math.max(0, rand)) : 0;
  return backoffSeconds(step) * 1000 + Math.floor(unit * 1000);
}

export function formatLogLine(entry) {
  const raw = entry?.status;
  const numeric = typeof raw === 'string' && /^[1-5]\d\d$/.test(raw);
  const status = STATUSES.has(raw) || numeric ? raw : 'unknown';
  return JSON.stringify({ job_id: safeJobId(entry?.job_id), status });
}

function delay(ms, signal) {
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    if (signal?.aborted) finish();
    else signal?.addEventListener('abort', finish, { once: true });
  });
}

function normalizeBase(raw) {
  const base = new URL(raw ?? '');
  if (base.protocol !== 'http:' && base.protocol !== 'https:') {
    throw Object.assign(new Error('config'), { code: 'config' });
  }
  return base.toString().replace(/\/$/, '');
}

function requiredToken(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw Object.assign(new Error('config'), { code: 'config' });
  }
  return raw;
}

function slotsLimit(raw) {
  if (raw == null || raw === '') return DEFAULT_DEV_SLOTS;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : DEFAULT_DEV_SLOTS;
}

function workerName(env) {
  const raw = (env.BRIDGE_WORKER_ID || `w-${process.pid}`).trim().slice(0, 128);
  return raw || `w-${process.pid}`;
}

function wtDirOf(options, env) {
  return options.wtDir || env.BRIDGE_WT_DIR || DEFAULT_WT_DIR;
}

const ownPids = new Set();

/** 只数本进程 spawn 且尚未退出的子进程。机器上其它 grok.exe 不占槽。 */
export function ownChildCount() {
  return ownPids.size;
}

function trackChild(child) {
  const pid = child?.pid;
  if (typeof pid !== 'number') return;
  ownPids.add(pid);
  child.on?.('exit', () => ownPids.delete(pid));
}

export function defaultSlotsBusy() {
  return Promise.resolve(ownChildCount());
}

function fileLog(env) {
  const dir = env.BRIDGE_WT_DIR || DEFAULT_WT_DIR;
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'bridge-worker.log');
  return (entry) => appendFileSync(file, `${formatLogLine(entry)}\n`);
}

function waitChild(child, signal) {
  return new Promise((resolve) => {
    const finish = (code) => resolve(code);
    child.on('exit', (code) => finish(code));
    const stop = () => {
      child.kill();
      finish(null);
    };
    if (signal?.aborted) stop();
    else signal?.addEventListener('abort', stop, { once: true });
  });
}

const TEXT_KINDS = new Set(['qa', 'chat']);
const ORGANIZE_SHAPE = '{"items":[{"title":"","content_md":"","question":"","key_points":[],"tags":[]}]}';
const PPT_SHAPE = '[{"title":"","points":[]}]';

function messageLines(payload) {
  const messages = Array.isArray(payload?.messages) ? payload.messages : [];
  return messages.map((item) => ({
    role: typeof item?.role === 'string' ? item.role : 'user',
    content: typeof item?.content === 'string' ? item.content : '',
  }));
}

function payloadObject(payload) {
  return payload !== null && typeof payload === 'object' && !Array.isArray(payload) ? payload : null;
}

/** 取 OpenAI 风格 { schema } 或本身带 type 的 JSON Schema。null 不算。 */
export function schemaOf(job) {
  const raw = payloadObject(job?.payload_redacted)?.json_schema;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const inner = raw.schema;
  if (inner && typeof inner === 'object' && !Array.isArray(inner)) return inner;
  return raw.type ? raw : null;
}

function fail(code) {
  return Object.assign(new Error(code), { code });
}

/** 混在说明文字里的多个顶层对象或数组里，取最后一个能被 JSON.parse 的。不扫裸字符串。 */
export function lastTopLevelJson(text) {
  const src = String(text ?? '');
  let last;
  let found = false;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (ch !== '{' && ch !== '[') continue;
    const end = jsonEnd(src, i);
    if (end < 0) continue;
    try {
      last = JSON.parse(src.slice(i, end + 1));
      found = true;
      i = end;
    } catch {
      // 花括号不成对时继续往后找。
    }
  }
  return found ? last : undefined;
}

function jsonEnd(text, start) {
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let j = start; j < text.length; j += 1) {
    const ch = text[j];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      continue;
    }
    if (ch === '{' || ch === '[') depth += 1;
    else if (ch === '}' || ch === ']') {
      depth -= 1;
      if (depth === 0) return j;
    }
  }
  return -1;
}

function matchesSchema(value, schema) {
  if (!schema || typeof schema !== 'object') return false;
  if (Array.isArray(schema.enum) && !schema.enum.some((item) => item === value)) return false;
  const type = schema.type;
  if (type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const props = schema.properties && typeof schema.properties === 'object' ? schema.properties : {};
    const required = Array.isArray(schema.required) ? schema.required : [];
    if (required.some((key) => !Object.hasOwn(value, key))) return false;
    for (const key of Object.keys(value)) {
      if (Object.hasOwn(props, key)) {
        if (!matchesSchema(value[key], props[key])) return false;
      } else if (schema.additionalProperties === false) return false;
      else if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
        if (!matchesSchema(value[key], schema.additionalProperties)) return false;
      }
    }
    return true;
  }
  if (type === 'array') {
    if (!Array.isArray(value)) return false;
    if (Number.isFinite(schema.minItems) && value.length < schema.minItems) return false;
    if (Number.isFinite(schema.maxItems) && value.length > schema.maxItems) return false;
    return !schema.items || value.every((item) => matchesSchema(item, schema.items));
  }
  if (type === 'string') {
    if (typeof value !== 'string') return false;
    if (Number.isFinite(schema.minLength) && [...value].length < schema.minLength) return false;
    if (Number.isFinite(schema.maxLength) && [...value].length > schema.maxLength) return false;
    return true;
  }
  if (type === 'integer' || type === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) return false;
    if (type === 'integer' && !Number.isInteger(value)) return false;
    if (Number.isFinite(schema.minimum) && value < schema.minimum) return false;
    if (Number.isFinite(schema.maximum) && value > schema.maximum) return false;
    return true;
  }
  if (type === 'boolean') return typeof value === 'boolean';
  if (type === 'null') return value === null;
  return true;
}

/** 已有字符串 content 的原样回传。schema 对象或数组包成 { content }，供桥接提供方读取。 */
function providerResult(value) {
  if (value && typeof value === 'object' && !Array.isArray(value) && typeof value.content === 'string') {
    return value;
  }
  return { content: JSON.stringify(value) };
}

function shapeLine(job, payload) {
  if (schemaOf(job)) return 'The JSON must match json_schema in the payload.';
  const scene = typeof payload?.scene === 'string' ? payload.scene : job?.kind;
  if (scene === 'organize' || job?.kind === 'organize') return `Expected shape: ${ORGANIZE_SHAPE}`;
  if (job?.kind === 'ppt' || scene === 'ppt_outline' || scene === 'ppt_content') {
    return `Expected shape: ${PPT_SHAPE}`;
  }
  return 'Expected shape: one JSON object or array.';
}

/** qa / chat 只要纯文本。其它 kind 把符合 schema 的 JSON 写入 RESULT.json，不打印到 stdout。 */
export function taskFileText(job) {
  const payload = job?.payload_redacted;
  if (!TEXT_KINDS.has(job?.kind)) {
    const body = payloadObject(payload);
    const raw = typeof payload === 'string' ? payload : JSON.stringify(payload ?? null);
    return [
      `# ${job?.kind ?? 'task'}`,
      'Output only JSON. Write it to RESULT.json in this directory. Do not print the JSON to stdout. Do not call tools.',
      shapeLine(job, body),
      '',
      raw,
    ].join('\n');
  }
  const body = payloadObject(payload) ? { ...payload } : {};
  delete body.json_schema;
  const request = {
    scene: typeof body.scene === 'string' ? body.scene : job.kind,
    model: body.model ?? null,
    reasoning: body.reasoning ?? null,
    max_tokens: body.max_tokens ?? null,
    messages: messageLines(body),
  };
  return [
    `# ${job.kind}`,
    'Answer in plain text. Do not use a JSON schema. Do not call tools.',
    'Write RESULT.json as {"content":"<the plain text answer>"}.',
    'content is the answer only.',
    '',
    JSON.stringify(request),
  ].join('\n');
}

/** 默认适配器。spawn 可注入；测试不启动 grok.exe。只杀掉本次拉起的子进程。 */
export function createRunBuild(options = {}) {
  const env = options.env ?? process.env;
  const spawnImpl = options.spawn ?? spawn;
  const wt = wtDirOf(options, env);
  return async function runBuild(job, ctx) {
    const id = safeJobId(job?.id);
    if (!id) throw Object.assign(new Error('build_failed'), { code: 'build_failed' });
    const dir = path.join(wt, 'bridge-jobs', id);
    await mkdir(dir, { recursive: true });
    const task = path.join(dir, 'TASK.md');
    const text = taskFileText(job);
    await writeFile(task, text);
    const prompt = `Read ${task} and follow it exactly, then exit.`;
    const args = resolveBuildArgs(env, prompt, dir);
    const bin = env.GROK_BUILD_BIN || DEFAULT_BUILD_BIN;
    const buildLog = createWriteStream(path.join(dir, 'build.log'), { flags: 'a' });
    const child = spawnImpl(bin, args, {
      ...BUILD_SPAWN_OPTIONS,
      cwd: dir,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    trackChild(child);
    const stdoutChunks = [];
    const keep = (stream, intoStdout) => {
      stream?.on('data', (chunk) => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
        if (intoStdout) stdoutChunks.push(buf);
        buildLog.write(buf);
      });
    };
    keep(child.stdout, true);
    keep(child.stderr, false);
    try {
      const code = await waitChild(child, ctx?.signal);
      if (ctx?.signal?.aborted) throw Object.assign(new Error('timeout'), { code: 'timeout' });
      if (code !== 0) throw fail('build_failed');
      const schema = schemaOf(job);
      let raw = null;
      try {
        raw = await readFile(path.join(dir, 'RESULT.json'), 'utf8');
      } catch {
        raw = null;
      }
      if (raw == null) {
        const parsed = lastTopLevelJson(Buffer.concat(stdoutChunks).toString('utf8'));
        if (parsed === undefined) throw fail('no_result');
        if (schema && !matchesSchema(parsed, schema)) throw fail('schema_failed');
        return providerResult(parsed);
      }
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch {
        if (schema) throw fail('schema_failed');
        return raw;
      }
      if (schema && !matchesSchema(parsed, schema)) throw fail('schema_failed');
      return providerResult(parsed);
    } finally {
      await new Promise((resolve) => buildLog.end(resolve));
    }
  };
}

async function runWithLimit(runBuild, job, signal, limitMs) {
  const ac = new AbortController();
  const stopOuter = () => ac.abort();
  if (signal?.aborted) ac.abort();
  else signal?.addEventListener('abort', stopOuter, { once: true });
  let timer;
  const timed = new Promise((resolve) => {
    timer = setTimeout(() => {
      ac.abort();
      resolve({ timeout: true });
    }, limitMs);
  });
  const work = Promise.resolve()
    .then(() => runBuild(job, { signal: ac.signal }))
    .then((result) => ({ timeout: false, result }))
    .catch((error) => ({ timeout: false, error }));
  const winner = await Promise.race([timed, work]);
  clearTimeout(timer);
  signal?.removeEventListener('abort', stopOuter);
  if (winner.timeout || winner.error?.code === 'timeout') return { ok: false, error: 'timeout' };
  if (winner.error) {
    const code = winner.error.code;
    const error = code === 'no_result' || code === 'schema_failed' ? code : 'build_failed';
    return { ok: false, error };
  }
  if (findBridgePii(winner.result)) return { ok: false, error: 'bridge_payload_rejected' };
  return { ok: true, result: winner.result };
}

function outcomeStatus(outcome) {
  if (outcome.ok) return 'succeeded';
  if (outcome.error === 'timeout') return 'timeout';
  if (outcome.error === 'bridge_payload_rejected') return 'rejected';
  return 'failed';
}

function terminalStatus(status) {
  return status === 400 || status === 404 || status === 410 || (status >= 400 && status < 500 && status !== 408 && status !== 429);
}

/** 400/404/410 与其它非 408/429 的 4xx 记真实状态码后放下。5xx、408、429、网络错误才退避，有次数和时间上限。 */
export async function completeJob(fetchImpl, url, headers, outcome, sleep, signal, log, jobId, clock = Date.now) {
  const body = outcome.ok
    ? { ok: true, result: outcome.result }
    : { ok: false, error: outcome.error };
  const started = clock();
  let step = 0;
  let tries = 0;
  const giveUp = () => {
    log({ job_id: jobId, status: 'give_up' });
    return {};
  };
  for (;;) {
    if (signal?.aborted) return {};
    if (tries >= COMPLETE_MAX_ATTEMPTS || clock() - started >= COMPLETE_LIMIT_MS) return giveUp();
    let status = 0;
    try {
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      status = res.status;
    } catch {
      status = 0;
    }
    tries += 1;
    if (status === 401) return { exit: 401 };
    if (status === 200) return {};
    if (status === 409) {
      log({ job_id: jobId, status: 'conflict' });
      return {};
    }
    const code = status >= 100 && status <= 599 ? String(status) : null;
    if (terminalStatus(status)) {
      log({ job_id: jobId, status: code });
      return {};
    }
    log({ job_id: jobId, status: status === 0 ? 'network_error' : code });
    if (tries >= COMPLETE_MAX_ATTEMPTS || clock() - started >= COMPLETE_LIMIT_MS) return giveUp();
    await sleep(completeDelayMs(step));
    step += 1;
  }
}

export async function runWorker(options = {}) {
  const env = options.env ?? process.env;
  const log = options.log ?? fileLog(env);
  let base;
  let token;
  try {
    base = normalizeBase(env.LLM_BRIDGE_URL);
    token = requiredToken(env.LLM_BRIDGE_TOKEN);
    if (env.GROK_BUILD_ARGS) resolveBuildArgs(env, '', '');
  } catch {
    log({ status: 'config' });
    return { exit: 1 };
  }
  const slots = slotsLimit(env.BRIDGE_DEV_SLOTS);
  const headers = {
    authorization: `Bearer ${token}`,
    'x-bridge-worker': workerName(env),
  };
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const signal = options.signal;
  const sleep = options.sleep ?? ((ms) => delay(ms, signal));
  const slotsBusy = options.slotsBusy ?? defaultSlotsBusy;
  const runBuild = options.runBuild ?? createRunBuild(options);
  let step = 0;
  const wait = async (status, jobId) => {
    log(jobId ? { job_id: jobId, status } : { status });
    await sleep(backoffSeconds(step) * 1000);
    step += 1;
  };
  while (!signal?.aborted) {
    let count;
    try {
      count = await slotsBusy();
    } catch {
      await wait('slots_error');
      continue;
    }
    // 领取前检查。满了就退避，不先 claim。
    if (count >= slots) {
      await wait('slots_full');
      continue;
    }
    let res;
    try {
      res = await fetchImpl(`${base}/api/internal/bridge/claim`, {
        method: 'POST',
        headers,
      });
    } catch {
      await wait('network_error');
      continue;
    }
    if (signal?.aborted) break;
    if (res.status === 401) {
      log({ status: 'unauthorized' });
      return { exit: 401 };
    }
    if (res.status === 204) {
      await wait('idle');
      continue;
    }
    if (res.status !== 200) {
      await wait('claim_error');
      continue;
    }
    let job;
    try {
      job = await res.json();
    } catch {
      await wait('claim_error');
      continue;
    }
    const id = safeJobId(job?.id);
    if (!id) {
      await wait('claim_error');
      continue;
    }
    log({ job_id: id, status: 'claimed' });
    step = 0;
    const outcome = await runWithLimit(runBuild, { ...job, id }, signal, JOB_LIMIT_MS);
    log({ job_id: id, status: outcomeStatus(outcome) });
    const sent = await completeJob(
      fetchImpl,
      `${base}/api/internal/bridge/jobs/${id}/complete`,
      headers,
      outcome,
      sleep,
      signal,
      log,
      id,
    );
    if (sent.exit === 401) {
      log({ job_id: id, status: 'unauthorized' });
      return { exit: 401 };
    }
    step = 0;
  }
  return { exit: 0 };
}

const invoked =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked) {
  runWorker()
    .then((res) => process.exit(res.exit === 401 || res.exit === 1 ? 1 : 0))
    .catch(() => process.exit(1));
}
