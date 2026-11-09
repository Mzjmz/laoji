/** OPS-6：试用队列只读监视。注入 spawn 与时钟，不连库、不调用 docker。 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { WATCH_SQL, assertWatchSql, backoffMs, readWorkerLeaseSeconds, runLoop, runOnce, type WatchIo } from '../../../scripts/ops/trial-queue-watch.mjs';

const PORTS = JSON.stringify({ '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: '55322' }] });
const QUIET = 'q|0||no\ne|0\n';
const OLD = '11111111-1111-4111-8111-111111111111';
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const MISS = `q|1|100|no\nd|${OLD}|chat|queued|0\ne|0\n`;
const HIT = `q|1|200|yes\nd|${OLD}|chat|queued|1\ne|0\n`;
const QUEUED = `[trial-watch] queued 堵塞：最老任务已等 200s（id=${OLD}, kind=chat）。worker 可能卡在 completeJob。`;
const spin = (id: string, status: string) => `[trial-watch] complete 空转：job ${id} 持续 ${status} ≥ 3min，主循环可能已堵。`;

function harness(over: Partial<{ stdout: string; status: number; ports: string; log: string | null; now: number; inspectStatus: number }> = {}) {
  const box = { stdout: QUIET, status: 0, ports: PORTS, log: null as string | null, now: 0, inspectStatus: 0, ...over };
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
});
