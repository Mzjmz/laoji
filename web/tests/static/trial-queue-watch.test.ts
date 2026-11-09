/** OPS-6：试用队列只读监视。注入 spawn 与时钟，不连库、不调用 docker。 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { WATCH_SQL, assertWatchSql, backoffMs, readWorkerLeaseSeconds, runLoop, runOnce, type WatchIo, type WorkerProbe } from '../../../scripts/ops/trial-queue-watch.mjs';

const PORTS = JSON.stringify({ '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: '55322' }] });
const QUIET = 'q|0||no\ne|0\n';
const OLD = '11111111-1111-4111-8111-111111111111';
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const MISS = `q|1|100|no\nd|${OLD}|chat|queued|0\ne|0\n`;
const HIT = `q|1|200|yes\nd|${OLD}|chat|queued|1\ne|0\n`;
const QUEUED = `[trial-watch] queued 堵塞：最老任务已等 200s（id=${OLD}, kind=chat）。worker 可能卡在 completeJob。`;
const spin = (id: string, status: string) => `[trial-watch] complete 空转：job ${id} 持续 ${status} ≥ 3min，主循环可能已堵。`;

const LOG = 'D:\\codeSpace\\BigModel\\laoji\\wt\\bridge-trial\\bridge-worker.log';
const runRow = (id: string, kind: string, age: number, past: 'yes' | 'no') => `r|${id}|${kind}|running|1|${age}|${past}`;
const longChat = (id: string, kind: string, age: number) => `[trial-watch] running 过久：id=${id.slice(0, 8)} kind=${kind} 已 ${age}s（chat/qa > 5min；无 claimed_at，用 created_at）。`;
const longOther = (id: string, kind: string) => `[trial-watch] running 过期：id=${id.slice(0, 8)} kind=${kind} 仍 running 且已过 expires_at（默认 created_at+15min）。`;
const downLine = (pid: number | null) => `[trial-watch] worker 失联：进程不在（pid=${pid ?? 'none'}，log=${LOG}）。`;
const staleLine = (age: number, pid: number) => `[trial-watch] worker 日志停滞：${age}s 无新行（pid=${pid}，log=${LOG}）。`;

function harness(over: Partial<{ stdout: string; status: number; ports: string; log: string | null; now: number; inspectStatus: number; probe: WorkerProbe | null }> = {}) {
  const box = { stdout: QUIET, status: 0, ports: PORTS, log: null as string | null, now: 0, inspectStatus: 0, probe: null as WorkerProbe | null, ...over };
  const calls: { args: readonly string[]; input: string | null }[] = [];
  let raw: string | null = null;
  const io: WatchIo = {
    now: () => box.now,
    spawn(args, input) {
      calls.push({ args, input });
      return args[0] === 'inspect' ? { status: box.inspectStatus, stdout: box.ports } : { status: box.status, stdout: box.stdout };
    },
    readWorkerLog: () => box.log,
    readState: () => raw,
    writeState(text) { raw = text; },
    ...(box.probe ? { probeWorker: () => box.probe } : {}),
  };
  return { box, calls, io };
}

describe('scripts/ops/trial-queue-watch', () => {
  it('检查一：未满 3 分钟不报，超过则报最老 queued', () => {
    const miss = harness({ stdout: MISS });
    expect(runOnce({ SUPABASE_DB_URL: 'postgresql://127.0.0.1:55322/postgres' }, miss.io)).toMatchObject({ code: 0, lines: [] });
    const exec = miss.calls.find((call) => call.args[0] === 'exec');
    expect(exec?.args.slice(0, 3)).toEqual(['exec', '-i', 'supabase_db_laoji']);
    expect(exec?.input).toBe(WATCH_SQL);
    const secret = 'pw-ops6-should-not-leak';
    const hit = harness({ stdout: HIT });
    const loud = runOnce({ SUPABASE_DB_URL: `postgresql://postgres:${secret}@localhost:55322/postgres` }, hit.io);
    expect(loud).toMatchObject({ code: 2, lines: [QUEUED] });
    expect(JSON.stringify({ loud, calls: hit.calls })).not.toContain(secret);
  });
  it('检查二：running 且 claim_expires_at 已过期就告警', () => {
    expect(runOnce({}, harness({ stdout: 'q|0||no\ne|2\n' }).io).lines).toEqual(['[trial-watch] 租约过期仍 running：2 条 claim 已过期。']);
  });
  it('同一 job 的 network_error 或 404 连续满 3 分钟才告警，5 分钟内不重复', () => {
    const h = harness();
    const log = (id: string, status: string) => `${JSON.stringify({ job_id: id, status })}\n`;
    const step = (now: number, id: string, status: string, lines: string[]) => {
      h.box.now = now; h.box.log = log(id, status); expect(runOnce({}, h.io).lines).toEqual(lines);
    };
    step(0, OLD, 'network_error', []);
    step(179_000, OLD, 'network_error', []);
    step(180_000, OLD, 'network_error', [spin(OLD, 'network_error')]);
    step(240_000, OLD, 'network_error', []);
    step(1_000_000, B, '404', []);
    step(1_180_000, B, '404', [spin(B, '404')]);
  });
  it('cancelled/failed 同一 id 只报一次，新 id 仍报', () => {
    const h = harness();
    h.box.stdout = `${QUIET}t|${A}|chat|cancelled|1\n`;
    expect(runOnce({}, h.io).lines).toEqual(['[trial-watch] cancelled/failed：id=aaaaaaaa kind=chat status=cancelled attempts=1']);
    h.box.stdout = `${QUIET}t|${A}|chat|cancelled|1\nt|${B}|ppt|failed|3\n`;
    expect(runOnce({}, h.io).lines).toEqual(['[trial-watch] cancelled/failed：id=bbbbbbbb kind=ppt status=failed attempts=3']);
    expect(WATCH_SQL).not.toMatch(/kind in/i);
    expect(WATCH_SQL).toContain("created_at > now() - interval '10 minutes'");
  });
  it('同一条件 5 分钟去抖，恢复后立即再报', () => {
    const h = harness({ stdout: HIT });
    const step = (now: number, stdout: string, lines: string[]) => { h.box.now = now; h.box.stdout = stdout; expect(runOnce({}, h.io).lines).toEqual(lines); };
    step(0, HIT, [QUEUED]);
    step(60_000, HIT, []);
    step(300_000, HIT, [QUEUED]);
    step(300_001, MISS, []);
    step(300_002, HIT, [QUEUED]);
  });
  it('非 55322、非本机或远程 docker 被拒绝且不执行查询', () => {
    const secret = 'pw-ops6-should-not-leak';
    const badPort = harness();
    const port = runOnce({ SUPABASE_DB_URL: `postgresql://postgres:${secret}@127.0.0.1:54329/postgres` }, badPort.io);
    expect(port).toMatchObject({ code: 1, lines: ['[trial-watch] config: port'] });
    expect(JSON.stringify(port) + JSON.stringify(badPort.calls)).not.toContain(secret);
    expect(badPort.calls).toEqual([]);
    const cloud = harness();
    const remote = runOnce({ SUPABASE_DB_URL: `postgresql://postgres:${secret}@db.example:55322/postgres` }, cloud.io);
    expect(remote.lines).toEqual(['[trial-watch] config: non-local']);
    expect(JSON.stringify(remote) + JSON.stringify(cloud.calls)).not.toContain(secret);
    expect(cloud.calls).toEqual([]);
    const docker = harness();
    expect(runOnce({ DOCKER_HOST: 'tcp://192.0.2.1:2375' }, docker.io).lines).toEqual(['[trial-watch] config: docker-host']);
    expect(docker.calls).toEqual([]);
    const mapped = harness();
    mapped.box.ports = JSON.stringify({ '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: '54329' }] });
    expect(runOnce({}, mapped.io).lines).toEqual(['[trial-watch] config: port']);
    expect(mapped.calls.map((call) => call.args[0])).toEqual(['inspect']);
  });
  it('非常量 SQL 与写语句被拒绝，监视 SQL 不含 120 或结果列', () => {
    const worker = fs.readFileSync(path.join(__dirname, '../../../tools/bridge-worker/worker.mjs'), 'utf8');
    expect(readWorkerLeaseSeconds(worker)).toBeNull();
    expect(readWorkerLeaseSeconds('lease_seconds: 90')).toBe(90);
    expect(() => assertWatchSql(WATCH_SQL)).not.toThrow();
    expect(WATCH_SQL.startsWith('set default_transaction_read_only = on;\nbegin read only;\n')).toBe(true);
    expect(WATCH_SQL).not.toMatch(/\b120\b|\b(payload_redacted|result)\b/);
    for (const word of ['insert', 'update', 'delete', 'drop', 'alter', 'truncate', 'create', 'grant']) expect(() => assertWatchSql(`select 1; ${word} t`)).toThrow('sql');
    expect(() => assertWatchSql('select 1')).toThrow('sql');
    const h = harness();
    h.io.leaseSeconds = 90;
    runOnce({}, h.io);
    expect(h.calls.find((call) => call.args[0] === 'exec')?.input).toBe(WATCH_SQL);
  });
  it('库不可达只提示一次，恢复后再次失败会再提示', () => {
    const h = harness({ inspectStatus: 1 });
    expect(runOnce({}, h.io)).toMatchObject({ code: 1, down: true, lines: ['[trial-watch] db: unreachable'] });
    expect(runOnce({}, h.io).lines).toEqual([]);
    h.box.inspectStatus = 0; expect(runOnce({}, h.io).code).toBe(0);
    h.box.status = 1; expect(runOnce({}, h.io).lines).toEqual(['[trial-watch] db: unreachable']);
    h.box.status = 0; expect(runOnce({}, h.io).code).toBe(0);
    h.box.stdout = 'noise\n'; expect(runOnce({}, h.io).lines).toEqual(['[trial-watch] db: unreachable']);
  });
  it('--once 不睡眠；持续模式在不可达时退避，SIGINT 后退出', async () => {
    expect([backoffMs(false, 60_000), backoffMs(true, 60_000), backoffMs(true, 120_000)]).toEqual([60_000, 240_000, 300_000]);
    const once = harness();
    let slept = false;
    const onceCode = await runLoop({}, { ...once.io, sleep() { slept = true; return Promise.resolve(); } }, { once: true });
    expect(onceCode).toBe(0);
    expect(slept).toBe(false);
    const loop = harness({ inspectStatus: 1 });
    const ac = new AbortController();
    const waits: number[] = [];
    const code = await runLoop({}, { ...loop.io, sleep(ms) { waits.push(ms); ac.abort(); return Promise.resolve(); } }, { once: false, signal: ac.signal });
    expect(code).toBe(1);
    expect(waits).toEqual([240_000]);
    expect(loop.calls.some((call) => call.args[0] === 'exec')).toBe(false);
  });
  it('chat/qa running 超过 5 分钟才报，其它 kind 只在已过 expires_at 时报', () => {
    const quiet = `${QUIET}${runRow(OLD, 'chat', 300, 'no')}\n${runRow(A, 'organize', 400, 'no')}\n${runRow(B, 'jobprep', 90, 'no')}\n`;
    expect(runOnce({}, harness({ stdout: quiet }).io).lines).toEqual([]);
    const hit = `${QUIET}${runRow(OLD, 'chat', 301, 'no')}\n${runRow(A, 'qa', 301, 'no')}\n${runRow(B, 'ppt', 90, 'yes')}\n`;
    expect(runOnce({}, harness({ stdout: hit }).io).lines).toEqual([longChat(OLD, 'chat', 301), longChat(A, 'qa', 301), longOther(B, 'ppt')]);
    expect(runOnce({}, harness({ stdout: `${QUIET}${runRow(OLD, 'organize', 301, 'yes')}\n` }).io).lines).toEqual([longOther(OLD, 'organize')]);
    expect(WATCH_SQL).toContain("status = 'running' order by created_at asc limit 20");
    expect(WATCH_SQL).toContain('expires_at <= now()');
  });
  it('running 过久按 id 去抖 5 分钟，恢复后立即再报', () => {
    const h = harness();
    const step = (now: number, age: number, lines: string[]) => {
      h.box.now = now;
      h.box.stdout = `${QUIET}${runRow(OLD, 'chat', age, 'no')}\n`;
      expect(runOnce({}, h.io).lines).toEqual(lines);
    };
    step(0, 301, [longChat(OLD, 'chat', 301)]);
    step(60_000, 360, []);
    step(300_000, 420, [longChat(OLD, 'chat', 420)]);
    step(300_001, 10, []);
    step(300_002, 301, [longChat(OLD, 'chat', 301)]);
  });
  it('worker 进程不在或日志超过 2 分钟无新行立刻告警，带 PID 和日志路径', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../../scripts/ops/trial-queue-watch.mjs'), 'utf8');
    expect(src).toContain('node scripts/ops/trial-queue-watch.mjs --once');
    expect(src).toContain('Get-CimInstance Win32_Process');
    const fresh: WorkerProbe = { pid: 7, alive: true, logPath: LOG, logMtimeMs: 0 };
    const h = harness({ probe: fresh });
    expect(runOnce({}, h.io)).toMatchObject({ code: 0, lines: [] });
    h.box.now = 120_000;
    expect(runOnce({}, h.io).lines).toEqual([]);
    h.box.now = 121_000;
    expect(runOnce({}, h.io).lines).toEqual([staleLine(121, 7)]);
    h.box.now = 130_000;
    expect(runOnce({}, h.io).lines).toEqual([]);
    const gone = harness({ probe: { pid: 7, alive: false, logPath: LOG, logMtimeMs: 0 } });
    expect(runOnce({}, gone.io).lines).toEqual([downLine(7)]);
    expect(gone.calls.map((call) => call.args[0])).toEqual(['inspect', 'exec']);
    gone.box.now = 60_000;
    expect(runOnce({}, gone.io).lines).toEqual([]);
    gone.box.now = 300_000;
    expect(runOnce({}, gone.io).lines).toEqual([downLine(7)]);
    gone.box.probe = { pid: 7, alive: true, logPath: LOG, logMtimeMs: 300_000 };
    gone.box.now = 300_001;
    expect(runOnce({}, gone.io).lines).toEqual([]);
    gone.box.probe = { pid: null, alive: false, logPath: LOG, logMtimeMs: 300_000 };
    gone.box.now = 300_002;
    expect(runOnce({}, gone.io).lines).toEqual([downLine(null)]);
    const missing = harness({ probe: { pid: 9, alive: true, logPath: LOG, logMtimeMs: null } });
    expect(runOnce({}, missing.io).lines).toEqual([`[trial-watch] worker 日志缺失（pid=9，log=${LOG}）。`]);
    const both = harness({ inspectStatus: 1, probe: { pid: 7, alive: false, logPath: LOG, logMtimeMs: 0 } });
    expect(runOnce({}, both.io)).toMatchObject({ code: 1, lines: ['[trial-watch] db: unreachable', downLine(7)] });
    expect(both.calls.map((call) => call.args[0])).toEqual(['inspect']);
  });
  it('连续 slots_full 超过 2 分钟且有 queued 立刻告警，带 PID 和日志路径', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../../scripts/ops/trial-queue-watch.mjs'), 'utf8');
    expect(src).toContain('Grok Bot');
    expect(src).toContain("Name='node.exe'");
    expect(src).not.toMatch(/taskkill|Stop-Process/);
    const full = '{"job_id":null,"status":"slots_full"}\n'.repeat(3);
    const bad = '{"job_id":null,"status":"slots_error"}\n';
    const idle = '{"job_id":null,"status":"idle"}\n';
    const queued = 'q|1|10|no\ne|0\n';
    const h = harness({ stdout: queued, log: bad, probe: { pid: 42, alive: true, logPath: LOG, logMtimeMs: 0, logSize: bad.length } });
    const mark = (since: number, now: number, n = 1) => `[trial-watch] worker 卡在 slots_full：已连续 ${Math.floor((now - since) / 1000)}s 且 queued=${n}（pid=42，log=${LOG}）。`;
    const step = (now: number, text: string, stdout: string, lines: string[]) => {
      h.box.now = now;
      h.box.log = text;
      h.box.stdout = stdout;
      h.box.probe = { pid: 42, alive: true, logPath: LOG, logMtimeMs: now, logSize: text.length };
      expect(runOnce({}, h.io).lines).toEqual(lines);
    };
    step(0, bad, queued, []);
    step(180_000, bad, queued, []);
    step(180_001, full, queued, []);
    step(300_001, full, queued, []);
    step(300_002, full, queued, [mark(180_001, 300_002)]);
    step(360_000, full, queued, []);
    step(600_002, full, queued, [mark(180_001, 600_002)]);
    step(600_003, full, QUIET, []);
    step(600_004, full, queued, [mark(180_001, 600_004)]);
    step(600_005, full + idle, queued, []);
    step(600_006, full + idle + full, queued, []);
    step(720_006, full + idle + full + full, queued, []);
    step(720_007, full + idle + full + full + full, queued, [mark(600_006, 720_007)]);
  });
  it('长日志里的旧行不算，只有新增的 slots_full 才累计', () => {
    const full = '{"job_id":null,"status":"slots_full"}\n';
    const idle = '{"job_id":null,"status":"claimed"}\n';
    const queued = 'q|2|10|no\ne|0\n';
    let text = idle;
    const h = harness({ stdout: queued, log: text, probe: { pid: 42, alive: true, logPath: LOG, logMtimeMs: 0, logSize: text.length } });
    const mark = (since: number, now: number) => `[trial-watch] worker 卡在 slots_full：已连续 ${Math.floor((now - since) / 1000)}s 且 queued=2（pid=42，log=${LOG}）。`;
    const step = (now: number, extra: string, lines: string[]) => {
      text += extra;
      h.box.now = now;
      h.box.log = text;
      h.box.stdout = queued;
      h.box.probe = { pid: 42, alive: true, logPath: LOG, logMtimeMs: now, logSize: text.length };
      expect(runOnce({}, h.io).lines).toEqual(lines);
    };
    step(0, '', []);
    step(5_000, full, []);
    step(125_000, full, []);
    step(125_001, full, [mark(5_000, 125_001)]);
    step(125_002, idle, []);
    step(130_000, full, []);
    step(250_000, full, []);
    step(250_001, full, [mark(130_000, 250_001)]);
  });
});
