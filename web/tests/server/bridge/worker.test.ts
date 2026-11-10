import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { server } from '@/mocks/node';
import { MemoryBridgeRepo } from '@/server/bridge/repo';
import {
  BUILD_SPAWN_OPTIONS,
  COMPLETE_LIMIT_MS,
  COMPLETE_MAX_ATTEMPTS,
  DEFAULT_BUILD_ARGS,
  DEFAULT_BUILD_BIN,
  JOB_LIMIT_MS,
  completeDelayMs,
  completeJob,
  countTasklistImages,
  createRunBuild,
  defaultSlotsBusy,
  ownChildCount,
  formatLogLine,
  resolveBuildArgs,
  runWorker,
  taskFileText,
  type ClaimJob,
  type SpawnLike,
  type WorkerOptions,
} from '../../../../tools/bridge-worker/worker.mjs';

const BASE = 'http://bridge.test';
const CLAIM = `${BASE}/api/internal/bridge/claim`;
const COMPLETE = `${BASE}/api/internal/bridge/jobs/:id/complete`;
const ENV = {
  LLM_BRIDGE_URL: BASE,
  LLM_BRIDGE_TOKEN: 'token-test',
  BRIDGE_WORKER_ID: 'worker-a',
  BRIDGE_DEV_SLOTS: '6',
};
const ROOT = path.resolve(__dirname, '../../../test-results/b6');
const dirs: string[] = [];

function claimed(over: Partial<ClaimJob> = {}): ClaimJob {
  return {
    id: 'job-1',
    kind: 'organize',
    attempts: 1,
    expires_at: '2026-10-29T00:15:00.000Z',
    payload_redacted: { scene: 'organize', note: 'PAYLOAD_SECRET' },
    ...over,
  };
}

function logsOf() {
  const logs: string[] = [];
  return {
    logs,
    log: (entry: { job_id?: unknown; status?: unknown }) => logs.push(formatLogLine(entry)),
  };
}

async function tempDir(): Promise<string> {
  await mkdir(ROOT, { recursive: true });
  const dir = await mkdtemp(path.join(ROOT, 'run-'));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function cycle(runBuild: WorkerOptions['runBuild'], env: WorkerOptions['env'] = ENV) {
  const ac = new AbortController();
  const { logs, log } = logsOf();
  const seen = { auth: '', worker: '', body: null as unknown };
  server.use(
    http.post(CLAIM, ({ request }) => {
      seen.auth = request.headers.get('authorization') ?? '';
      seen.worker = request.headers.get('x-bridge-worker') ?? '';
      return HttpResponse.json(claimed());
    }),
    http.post(COMPLETE, async ({ request }) => {
      seen.body = await request.json();
      ac.abort();
      return HttpResponse.json({ id: 'job-1', status: 'ok' });
    }),
  );
  const res = await runWorker({
    env,
    signal: ac.signal,
    slotsBusy: async () => 0,
    log,
    runBuild,
    sleep: async () => ac.abort(),
  });
  return { res, logs, seen };
}

describe('bridge worker', () => {
  it('默认 spawn 含 windowsHide，GROK_BUILD_ARGS 覆盖占位符', () => {
    expect(BUILD_SPAWN_OPTIONS).toEqual({ windowsHide: true, detached: false, shell: false });
    expect(DEFAULT_BUILD_BIN).toBe('C:\\Users\\pc\\.grok\\bin\\grok.exe');
    expect([...DEFAULT_BUILD_ARGS]).toEqual([
      '-p',
      '{prompt}',
      '--always-approve',
      '--cwd',
      '{cwd}',
    ]);
    expect(resolveBuildArgs({}, 'Read T and follow it exactly, then exit.', 'D:\\job')).toEqual([
      '-p',
      'Read T and follow it exactly, then exit.',
      '--always-approve',
      '--cwd',
      'D:\\job',
    ]);
    expect(
      resolveBuildArgs({ GROK_BUILD_ARGS: '["--cwd","{cwd}","-p","{prompt}"]' }, 'P', 'D:\\wt'),
    ).toEqual(['--cwd', 'D:\\wt', '-p', 'P']);
  });

  it('tasklist 文本只数 grok.exe，测试不调用 tasklist', () => {
    const text =
      '"grok.exe","11","Console","1","1 K"\r\n"node.exe","22","Console","1","1 K"\r\n"grok.exe","33","Console","1","1 K"';
    expect(countTasklistImages(text)).toBe(2);
    expect(
      countTasklistImages('INFO: No tasks are running which match the specified criteria.'),
    ).toBe(0);
  });

  it('日志行只有 job_id 和 status', () => {
    expect(formatLogLine({ job_id: 'job-1', status: 'succeeded' })).toBe(
      '{"job_id":"job-1","status":"succeeded"}',
    );
    expect(formatLogLine({ job_id: 'secret payload', status: '13800138000' })).toBe(
      '{"job_id":null,"status":"unknown"}',
    );
  });

  it('空闲退避从 5 秒加到 15 秒封顶', async () => {
    vi.useFakeTimers();
    const waits: number[] = [];
    const ac = new AbortController();
    server.use(http.post(CLAIM, () => new HttpResponse(null, { status: 204 })));
    await runWorker({
      env: ENV,
      signal: ac.signal,
      slotsBusy: async () => 0,
      log: logsOf().log,
      runBuild: async () => ({ content: 'unused' }),
      sleep: async (ms) => {
        waits.push(ms);
        if (waits.length >= 12) ac.abort();
        await vi.advanceTimersByTimeAsync(ms);
      },
    });
    expect(waits).toEqual([5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 15].map((n) => n * 1000));
  });

  it('网络错误同样退避，拿到任务后回到 5 秒', async () => {
    vi.useFakeTimers();
    const waits: number[] = [];
    const ac = new AbortController();
    let claims = 0;
    server.use(
      http.post(CLAIM, () => {
        claims += 1;
        if (claims === 1) return HttpResponse.error();
        if (claims === 2) return HttpResponse.json(claimed());
        return new HttpResponse(null, { status: 204 });
      }),
      http.post(COMPLETE, () => HttpResponse.json({ id: 'job-1', status: 'succeeded' })),
    );
    await runWorker({
      env: ENV,
      signal: ac.signal,
      slotsBusy: async () => 0,
      log: logsOf().log,
      runBuild: async () => ({ content: 'pong' }),
      sleep: async (ms) => {
        waits.push(ms);
        if (waits.length >= 2) ac.abort();
        await vi.advanceTimersByTimeAsync(ms);
      },
    });
    expect(waits).toEqual([5_000, 5_000]);
  });

  it('槽满不领取', async () => {
    vi.useFakeTimers();
    const waits: number[] = [];
    const ac = new AbortController();
    let claims = 0;
    server.use(
      http.post(CLAIM, () => {
        claims += 1;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    await runWorker({
      env: ENV,
      signal: ac.signal,
      slotsBusy: async () => 6,
      log: logsOf().log,
      sleep: async (ms) => {
        waits.push(ms);
        if (waits.length >= 2) ac.abort();
        await vi.advanceTimersByTimeAsync(ms);
      },
    });
    expect(claims).toBe(0);
    expect(waits).toEqual([5_000, 6_000]);
  });

  it('成功回传，日志不含正文', async () => {
    const { res, logs, seen } = await cycle(async () => ({ content: 'pong' }));
    expect(res.exit).toBe(0);
    expect(seen.auth).toBe('Bearer token-test');
    expect(seen.worker).toBe('worker-a');
    expect(seen.body).toEqual({ ok: true, result: { content: 'pong' } });
    expect(logs.join('\n')).not.toContain('PAYLOAD_SECRET');
    expect(logs.join('\n')).not.toContain('pong');
  });

  it('Build 抛错回传 failed，不含异常原文', async () => {
    const { logs, seen } = await cycle(async () => {
      throw new Error('PAYLOAD_SECRET 13800138000');
    });
    expect(seen.body).toEqual({ ok: false, error: 'build_failed' });
    const text = `${logs.join('\n')}\n${JSON.stringify(seen.body)}`;
    expect(text).not.toContain('PAYLOAD_SECRET');
    expect(text).not.toContain('13800138000');
  });

  it('result 里的手机、邮箱、身份证不回传', async () => {
    const bodies: unknown[] = [];
    for (const sample of ['13800138000', 'a@b.com', '310115199506121234']) {
      const { logs, seen } = await cycle(async () => sample);
      bodies.push(seen.body);
      expect(logs.join('\n')).not.toContain(sample);
      expect(JSON.stringify(seen.body)).not.toContain(sample);
    }
    expect(bodies).toEqual([
      { ok: false, error: 'bridge_payload_rejected' },
      { ok: false, error: 'bridge_payload_rejected' },
      { ok: false, error: 'bridge_payload_rejected' },
    ]);
  });

  it('401 退出，不再领取', async () => {
    let claims = 0;
    let built = 0;
    const { logs, log } = logsOf();
    server.use(
      http.post(CLAIM, () => {
        claims += 1;
        return HttpResponse.json({ message: '13800138000' }, { status: 401 });
      }),
    );
    const res = await runWorker({
      env: ENV,
      slotsBusy: async () => 0,
      log,
      runBuild: async () => {
        built += 1;
        return {};
      },
      sleep: async () => {
        throw new Error('slept');
      },
    });
    expect(res.exit).toBe(401);
    expect(claims).toBe(1);
    expect(built).toBe(0);
    expect(logs.join('\n')).not.toContain('13800138000');
    expect(logs.join('\n')).toContain('"status":"unauthorized"');
  });

  it('超过 15 分钟放弃并杀掉本次子进程', async () => {
    vi.useFakeTimers();
    const dir = await tempDir();
    const ac = new AbortController();
    const { logs, log } = logsOf();
    let body: unknown = null;
    let killed = false;
    const opts: { windowsHide?: boolean; detached?: boolean; shell?: boolean; args?: string[] } =
      {};
    let markSpawned: () => void = () => {};
    const spawned = new Promise<void>((resolve) => {
      markSpawned = resolve;
    });
    const spawn: SpawnLike = (bin, args, options) => {
      opts.windowsHide = options.windowsHide;
      opts.detached = options.detached;
      opts.shell = options.shell;
      opts.args = args;
      expect(bin).toBe(DEFAULT_BUILD_BIN);
      const child = new EventEmitter();
      const spawnedChild = Object.assign(child, {
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        kill() {
          killed = true;
          child.emit('exit', null);
        },
      });
      markSpawned();
      return spawnedChild;
    };
    server.use(
      http.post(CLAIM, () => HttpResponse.json(claimed())),
      http.post(COMPLETE, async ({ request }) => {
        body = await request.json();
        ac.abort();
        return HttpResponse.json({ id: 'job-1', status: 'failed' });
      }),
    );
    const pending = runWorker({
      env: { ...ENV, GROK_BUILD_ARGS: '["-p","{prompt}","--cwd","{cwd}"]' },
      signal: ac.signal,
      slotsBusy: async () => 0,
      log,
      wtDir: dir,
      spawn,
      sleep: async () => ac.abort(),
    });
    await spawned;
    await vi.advanceTimersByTimeAsync(JOB_LIMIT_MS);
    await pending;
    expect(killed).toBe(true);
    expect(opts).toMatchObject({ windowsHide: true, detached: false, shell: false });
    expect(opts.args?.[0]).toBe('-p');
    expect(opts.args?.[1]).toContain('TASK.md');
    expect(opts.args?.[1]).toContain('follow it exactly, then exit.');
    expect(opts.args).not.toContain('--always-approve');
    expect(body).toEqual({ ok: false, error: 'timeout' });
    const task = await readFile(path.join(dir, 'bridge-jobs', 'job-1', 'TASK.md'), 'utf8');
    expect(task).toContain('PAYLOAD_SECRET');
    expect(logs.join('\n')).not.toContain('PAYLOAD_SECRET');
  });

  it('子进程输出只进 build.log', async () => {
    const dir = await tempDir();
    const ac = new AbortController();
    const { logs, log } = logsOf();
    let body: unknown = null;
    const spawn: SpawnLike = (bin, args, options) => {
      expect(bin).toBe(DEFAULT_BUILD_BIN);
      expect(options.windowsHide).toBe(true);
      expect(args.some((part) => part.includes('TASK.md'))).toBe(true);
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      const child = new EventEmitter();
      const spawnedChild = Object.assign(child, {
        stdout,
        stderr,
        kill() {
          child.emit('exit', null);
        },
      });
      queueMicrotask(() => {
        const result = path.join(dir, 'bridge-jobs', 'job-1', 'RESULT.json');
        stdout.write('CHILD_OUTPUT_SECRET');
        stdout.end();
        stderr.end();
        void writeFile(result, '{"content":"pong"}').then(() => child.emit('exit', 0));
      });
      return spawnedChild;
    };
    server.use(
      http.post(CLAIM, () => HttpResponse.json(claimed())),
      http.post(COMPLETE, async ({ request }) => {
        body = await request.json();
        ac.abort();
        return HttpResponse.json({ id: 'job-1', status: 'succeeded' });
      }),
    );
    await runWorker({
      env: ENV,
      signal: ac.signal,
      slotsBusy: async () => 0,
      log,
      wtDir: dir,
      spawn,
      sleep: async () => ac.abort(),
    });
    expect(body).toEqual({ ok: true, result: { content: 'pong' } });
    const buildLog = await readFile(path.join(dir, 'bridge-jobs', 'job-1', 'build.log'), 'utf8');
    expect(buildLog).toContain('CHILD_OUTPUT_SECRET');
    expect(logs.join('\n')).not.toContain('CHILD_OUTPUT_SECRET');
    expect(JSON.stringify(body)).not.toContain('CHILD_OUTPUT_SECRET');
    expect(logs.join('\n')).not.toContain('PAYLOAD_SECRET');
  });

  it('qa 用假 GROK_BUILD_BIN 入队、领取并完成，TASK 无 json_schema', async () => {
    const dir = await tempDir();
    const stub = path.join(dir, 'stub.mjs');
    await writeFile(
      stub,
      "import { writeFileSync } from 'node:fs';\nwriteFileSync('RESULT.json', JSON.stringify({ content: '合成结果，只验证接线' }));\n",
    );
    const repo = new MemoryBridgeRepo();
    const queued = await repo.enqueue({
      idempotency_key: 't81-06-qa',
      kind: 'qa',
      payload_redacted: {
        scene: 'qa',
        model: 'grok-4.3',
        reasoning: 'low',
        messages: [{ role: 'user', content: 'hello' }],
        max_tokens: 32,
        json_schema: { name: 'MustNotStore' },
      },
    });
    const claimed = await repo.claim('t81-06-worker');
    expect(claimed?.id).toBe(queued.id);
    const runBuild = createRunBuild({
      env: { GROK_BUILD_BIN: process.execPath, GROK_BUILD_ARGS: JSON.stringify([stub]) },
      wtDir: dir,
    });
    const result = await runBuild(claimed ?? queued, { signal: new AbortController().signal });
    const task = await readFile(path.join(dir, 'bridge-jobs', queued.id, 'TASK.md'), 'utf8');
    expect(task).toContain('Answer in plain text');
    expect(task).not.toContain('json_schema');
    expect(task).not.toContain('MustNotStore');
    expect(result).toEqual({ content: '合成结果，只验证接线' });
    const done = await repo.complete({
      id: queued.id,
      worker: 't81-06-worker',
      ok: true,
      result,
      error: null,
    });
    expect(done?.status).toBe('succeeded');
    expect(done?.result).toEqual({ content: '合成结果，只验证接线' });
    const chatTask = taskFileText({
      kind: 'chat',
      payload_redacted: {
        scene: 'chat',
        messages: [{ role: 'user', content: 'hi' }],
        json_schema: { name: 'MustNotStore' },
      },
    });
    expect(chatTask.startsWith('# chat')).toBe(true);
    expect(chatTask).not.toContain('json_schema');
    expect(chatTask).not.toContain('MustNotStore');
  });

  it('槽位只数自己的子进程；开发 grok 再多也在领取前放行', async () => {
    const busy = Array.from({ length: 8 }, (_, i) => `"grok.exe","${i + 1}","Console","1","1 K"`).join(
      '\r\n',
    );
    expect(countTasklistImages(busy)).toBe(8);
    const dir = await tempDir();
    let child!: EventEmitter & {
      pid: number;
      kill: () => void;
      emit: (event: 'exit', code: number) => boolean;
    };
    const run = createRunBuild({
      wtDir: dir,
      env: { GROK_BUILD_BIN: DEFAULT_BUILD_BIN },
      spawn: () => {
        const emitter = new EventEmitter();
        child = Object.assign(emitter, {
          pid: 424242,
          stdout: new PassThrough(),
          stderr: new PassThrough(),
          kill() {
            emitter.emit('exit', null);
          },
        });
        return child;
      },
    });
    const pending = run(
      { id: 'job-slot', kind: 'chat', payload_redacted: { messages: [] } },
      { signal: new AbortController().signal },
    );
    await vi.waitFor(() => expect(ownChildCount()).toBe(1));
    await expect(defaultSlotsBusy()).resolves.toBe(1);
    child.emit('exit', 1);
    await expect(pending).rejects.toThrow();
    expect(ownChildCount()).toBe(0);
    await expect(defaultSlotsBusy()).resolves.toBe(0);
    const ac = new AbortController();
    let claims = 0;
    server.use(
      http.post(CLAIM, () => {
        claims += 1;
        return HttpResponse.json(claimed({ id: 'job-chat', kind: 'chat' }));
      }),
      http.post(COMPLETE, () => {
        ac.abort();
        return HttpResponse.json({ id: 'job-chat', status: 'succeeded' });
      }),
    );
    await runWorker({
      env: ENV,
      signal: ac.signal,
      slotsBusy: defaultSlotsBusy,
      log: logsOf().log,
      runBuild: async () => ({ content: 'pong' }),
      sleep: async () => ac.abort(),
    });
    expect(claims).toBe(1);
  });

  it('非文本 kind 的 TASK 要求把 JSON 写入 RESULT.json，不要打到 stdout', () => {
    const organize = taskFileText(claimed());
    expect(organize.startsWith('# organize')).toBe(true);
    expect(organize).toContain('Write it to RESULT.json');
    expect(organize).toContain('Do not print the JSON to stdout');
    expect(organize).toContain('{"items":[');
    expect(organize).toContain('PAYLOAD_SECRET');
    const match = taskFileText(
      claimed({
        kind: 'jobprep',
        payload_redacted: {
          scene: 'job_match',
          json_schema: { name: 'job_match', strict: true, schema: { type: 'object' } },
        },
      }),
    );
    expect(match.startsWith('# jobprep')).toBe(true);
    expect(match).toContain('json_schema');
    expect(match).toContain('Do not print the JSON to stdout');
    const ppt = taskFileText(
      claimed({ kind: 'ppt', payload_redacted: { scene: 'ppt_outline', json_schema: null } }),
    );
    expect(ppt).toContain('[{"title":"","points":[]}]');
    expect(ppt).toContain('Do not print the JSON to stdout');
    expect(match).toContain('match json_schema');
  });
});

const MATCH_SCHEMA = {
  name: 'job_match',
  schema: {
    type: 'object',
    required: ['skills'],
    properties: {
      skills: {
        type: 'array',
        items: {
          type: 'object',
          required: ['level'],
          properties: { level: { enum: ['gap', 'partial', 'mastered'] } },
        },
      },
    },
  },
};

describe('stdout JSON without RESULT.json', () => {
  async function stubBuild(stdout: string, stderr = '') {
    const dir = await tempDir();
    const stub = path.join(dir, 'stub-stdout.mjs');
    await writeFile(
      stub,
      `process.stdout.write(${JSON.stringify(stdout)});\nprocess.stderr.write(${JSON.stringify(stderr)});\n`,
    );
    const runBuild = createRunBuild({
      env: { GROK_BUILD_BIN: process.execPath, GROK_BUILD_ARGS: JSON.stringify([stub]) },
      wtDir: dir,
    });
    return { dir, runBuild };
  }

  it('假 Build 只把最后一个顶层 JSON 打到 stdout 时仍回传', async () => {
    const organizeLog = await readFile(
      path.join(__dirname, 'fixtures/stdout-organize.log'),
      'utf8',
    );
    const { runBuild } = await stubBuild(organizeLog);
    const result = await runBuild(
      claimed({
        id: 'org-stdout',
        payload_redacted: { scene: 'organize', json_schema: null, note: 'x' },
      }),
      { signal: new AbortController().signal },
    );
    expect(JSON.parse((result as { content: string }).content).items[0].title).toBe('kept');
    const matchLog = await readFile(path.join(__dirname, 'fixtures/stdout-job-match.log'), 'utf8');
    const matched = await stubBuild(matchLog);
    const skills = await matched.runBuild(
      claimed({
        id: 'match-stdout',
        kind: 'jobprep',
        payload_redacted: { scene: 'job_match', json_schema: MATCH_SCHEMA },
      }),
      { signal: new AbortController().signal },
    );
    expect(JSON.parse((skills as { content: string }).content).skills[0].level).toBe('gap');
  });

  it('stderr 里的 JSON 不算结果，schema 不符记 schema_failed，无 JSON 记 no_result', async () => {
    const onlyErr = await stubBuild('', '{"items":[{"title":"kept"}]}');
    await expect(
      onlyErr.runBuild(claimed({ id: 'err-only' }), { signal: new AbortController().signal }),
    ).rejects.toMatchObject({ code: 'no_result' });
    const bad = await stubBuild('{"skills":[{"name":"Hive","level":"nope","evidence":[]}]}');
    await expect(
      bad.runBuild(
        claimed({
          id: 'bad-schema',
          kind: 'jobprep',
          payload_redacted: { scene: 'job_match', json_schema: MATCH_SCHEMA },
        }),
        { signal: new AbortController().signal },
      ),
    ).rejects.toMatchObject({ code: 'schema_failed' });
  });

  it('RESULT.json 优先于 stdout，stdout 里的手机号不回传', async () => {
    const dir = await tempDir();
    const stub = path.join(dir, 'stub-both.mjs');
    await writeFile(
      stub,
      "import { writeFileSync } from 'node:fs';\nwriteFileSync('RESULT.json', JSON.stringify({ content: 'from-file' }));\nprocess.stdout.write('{\"items\":[{\"title\":\"stdout\"}]}');\n",
    );
    const runBuild = createRunBuild({
      env: { GROK_BUILD_BIN: process.execPath, GROK_BUILD_ARGS: JSON.stringify([stub]) },
      wtDir: dir,
    });
    await expect(
      runBuild(claimed({ id: 'file-wins' }), { signal: new AbortController().signal }),
    ).resolves.toEqual({ content: 'from-file' });
    const phone = await stubBuild('{"items":[{"title":"13800138000"}]}');
    const ac = new AbortController();
    let body: unknown = null;
    server.use(
      http.post(CLAIM, () => HttpResponse.json(claimed({ id: 'pii-stdout' }))),
      http.post(COMPLETE, async ({ request }) => {
        body = await request.json();
        ac.abort();
        return HttpResponse.json({ id: 'pii-stdout', status: 'failed' });
      }),
    );
    await runWorker({
      env: {
        ...ENV,
        GROK_BUILD_BIN: process.execPath,
        GROK_BUILD_ARGS: JSON.stringify([path.join(phone.dir, 'stub-stdout.mjs')]),
      },
      signal: ac.signal,
      slotsBusy: async () => 0,
      log: logsOf().log,
      wtDir: phone.dir,
      sleep: async () => ac.abort(),
    });
    expect(body).toEqual({ ok: false, error: 'bridge_payload_rejected' });
    expect(JSON.stringify(body)).not.toContain('13800138000');
  });
});

const DONE = { ok: true as const, result: { content: 'pong' } };
function posted(status: number) {
  return async () => ({ status });
}

describe('completeJob', () => {
  it('200、401、409 立即结束', async () => {
    const sleeps: number[] = [];
    const sleep = async (ms: number) => {
      sleeps.push(ms);
    };
    const { logs, log } = logsOf();
    await expect(completeJob(posted(200), COMPLETE, {}, DONE, sleep, undefined, log, 'job-9')).resolves.toEqual({});
    await expect(completeJob(posted(401), COMPLETE, {}, DONE, sleep, undefined, log, 'job-9')).resolves.toEqual({
      exit: 401,
    });
    await completeJob(posted(409), COMPLETE, {}, DONE, sleep, undefined, log, 'job-9');
    expect(logs).toEqual(['{"job_id":"job-9","status":"conflict"}']);
    expect(sleeps).toEqual([]);
  });

  it('400、404、410 和其它 4xx 记真实状态码，不再请求', async () => {
    for (const status of [400, 403, 404, 410, 422]) {
      let calls = 0;
      const { logs, log } = logsOf();
      const sleeps: number[] = [];
      await completeJob(
        async () => {
          calls += 1;
          return { status };
        },
        COMPLETE,
        {},
        DONE,
        async (ms) => {
          sleeps.push(ms);
        },
        undefined,
        log,
        'job-9',
      );
      expect(calls).toBe(1);
      expect(sleeps).toEqual([]);
      expect(logs).toEqual([`{"job_id":"job-9","status":"${status}"}`]);
    }
  });

  it('408、429、5xx 和网络错误退避后成功；到次数或 5 分钟则 give_up', async () => {
    expect(completeDelayMs(0, 0)).toBe(5_000);
    expect(completeDelayMs(0, 0.5)).toBe(5_500);
    const sleeps: number[] = [];
    let calls = 0;
    const { logs, log } = logsOf();
    await completeJob(
      async () => {
        calls += 1;
        if (calls === 1) throw new Error('down');
        if (calls === 2) return { status: 503 };
        if (calls === 3) return { status: 408 };
        if (calls === 4) return { status: 429 };
        return { status: 200 };
      },
      COMPLETE,
      {},
      DONE,
      async (ms) => {
        sleeps.push(ms);
      },
      undefined,
      log,
      'job-9',
    );
    expect(calls).toBe(5);
    expect(sleeps).toHaveLength(4);
    expect(logs).toEqual([
      '{"job_id":"job-9","status":"network_error"}',
      '{"job_id":"job-9","status":"503"}',
      '{"job_id":"job-9","status":"408"}',
      '{"job_id":"job-9","status":"429"}',
    ]);
    const capped = logsOf();
    let now = 0;
    await completeJob(
      posted(500),
      COMPLETE,
      {},
      DONE,
      async () => {
        now += 1_000;
      },
      undefined,
      capped.log,
      'job-9',
      () => now,
    );
    expect(capped.logs.filter((line) => line.includes('network_error'))).toEqual([]);
    expect(capped.logs.filter((line) => line.includes('"500"'))).toHaveLength(COMPLETE_MAX_ATTEMPTS);
    expect(capped.logs.at(-1)).toBe('{"job_id":"job-9","status":"give_up"}');
    const timed = logsOf();
    let clock = 0;
    await completeJob(
      posted(502),
      COMPLETE,
      {},
      DONE,
      async () => {
        clock = COMPLETE_LIMIT_MS;
      },
      undefined,
      timed.log,
      'job-9',
      () => clock,
    );
    expect(timed.logs).toEqual([
      '{"job_id":"job-9","status":"502"}',
      '{"job_id":"job-9","status":"give_up"}',
    ]);
  });
});

describe('领取循环在完成后继续', () => {
  async function queue(plan: { kind: string; complete: number }[]) {
    const ac = new AbortController();
    const { logs, log } = logsOf();
    const ids: string[] = [];
    const seen: string[] = [];
    server.use(
      http.post(CLAIM, () => {
        const item = plan[ids.length];
        if (!item) {
          ac.abort();
          return new HttpResponse(null, { status: 204 });
        }
        const id = `job-${ids.length + 1}`;
        ids.push(id);
        return HttpResponse.json(claimed({ id, kind: item.kind }));
      }),
      http.post(COMPLETE, ({ request }) => {
        const id = new URL(request.url).pathname.split('/').at(-2) ?? '';
        seen.push(id);
        const item = plan[ids.indexOf(id)];
        return HttpResponse.json({ id, status: 'ok' }, { status: item?.complete ?? 500 });
      }),
    );
    const sleeps: number[] = [];
    await runWorker({
      env: ENV,
      signal: ac.signal,
      slotsBusy: async () => 0,
      log,
      runBuild: async () => ({ content: 'pong' }),
      sleep: async (ms) => {
        sleeps.push(ms);
        if (sleeps.length > 20) ac.abort();
      },
    });
    return { claims: ids.length, seen, logs, sleeps };
  }

  it('C-11 第一次 complete 失败后放弃，下一则 chat 仍被领取', async () => {
    const res = await queue([
      { kind: 'organize', complete: 500 },
      { kind: 'chat', complete: 200 },
    ]);
    expect(res.seen.filter((id) => id === 'job-1').length).toBe(COMPLETE_MAX_ATTEMPTS);
    expect(res.seen).toContain('job-2');
    expect(res.claims).toBe(2);
    expect(res.logs.some((line) => line.includes('"status":"500"'))).toBe(true);
    expect(res.logs.some((line) => line.includes('"status":"give_up"'))).toBe(true);
    expect(res.logs.filter((line) => line.includes('network_error')).length).toBeLessThan(3);
    expect(res.sleeps.length).toBeLessThan(20);
  });

  it('C-12 organize、jobprep、ppt、qa 之后 chat 仍能完成', async () => {
    const kinds = ['organize', 'jobprep', 'ppt', 'qa', 'chat'];
    const res = await queue(kinds.map((kind) => ({ kind, complete: 200 })));
    expect(res.seen).toEqual(['job-1', 'job-2', 'job-3', 'job-4', 'job-5']);
    expect(res.logs.filter((line) => line.includes('"status":"succeeded"'))).toHaveLength(5);
  });

  it('C-13 源数据删除导致 404 后放下，下一则 chat 仍完成', async () => {
    const res = await queue([
      { kind: 'organize', complete: 404 },
      { kind: 'chat', complete: 200 },
    ]);
    expect(res.seen).toEqual(['job-1', 'job-2']);
    expect(res.logs.some((line) => line === '{"job_id":"job-1","status":"404"}')).toBe(true);
    expect(res.logs.filter((line) => line.includes('network_error'))).toEqual([]);
    expect(res.logs.some((line) => line.includes('"job_id":"job-2"') && line.includes('succeeded'))).toBe(true);
  });
});
