import type { SupabaseClient } from '@supabase/supabase-js';
import { beforeAll, describe, expect, it } from 'vitest';
import { server } from '@/mocks/node';
import { MemoryJobCardRepo } from '@/server/prep/repo/memory';
import { JOB_CARD_COLS, SupabaseJobCardRepo } from '@/server/prep/repo/supabase';
import type { JobCardRow, MatchBasis, MatchConfidence, StepStatus } from '@/server/prep/repo/types';
import { SupabasePptProjectRepo } from '@/server/ppt/repo-supabase';
import { CARD, FOREIGN, GONE, OTHER, script, USER } from '../server/prep-repo-contract.test';
import { gate, serviceClient, withUsers, type LocalDb } from './local';

const opened = gate();
const JD = '岗'.repeat(50);
const PENDING: StepStatus = { breakdown: 'pending', match: 'pending', plan: 'pending' };
const st = (over: Partial<StepStatus>): StepStatus => ({ ...PENDING, ...over });
const pages = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ title: `第${i + 1}页`, points: ['甲', '乙'] }));
const range = {
  code: 'VALIDATION_ERROR',
  status: 400,
  details: { field: 'outline', reason: 'pages_range' },
};

function calm(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(calm);
  if (!value || typeof value !== 'object') return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (key === 'created_at' || key === 'updated_at') continue;
    out[key] = calm(item);
  }
  return out;
}

type Result = {
  data: Record<string, unknown>[] | Record<string, unknown> | null;
  error: { code?: string } | null;
};
interface Builder extends PromiseLike<Result> {
  select(cols?: string): Builder;
  insert(body: Record<string, unknown> | Record<string, unknown>[]): Builder;
  update(body: Record<string, unknown>): Builder;
  delete(): Builder;
  eq(col: string, value: string): Builder;
  single(): Promise<Result>;
}
const from = (client: SupabaseClient, table: string) => client.from(table) as unknown as Builder;

type DenyRow = {
  table: string;
  id: string;
  patch: Record<string, unknown>;
  insert: Record<string, unknown>;
  keep: string;
  value: unknown;
};

async function denied(actor: SupabaseClient, admin: SupabaseClient, row: DenyRow) {
  const read = await from(actor, row.table).select('id').eq('id', row.id);
  const updated = await from(actor, row.table).update(row.patch).eq('id', row.id).select('id');
  const removed = await from(actor, row.table).delete().eq('id', row.id).select('id');
  const inserted = await from(actor, row.table).insert(row.insert).select('id');
  expect(read.error ?? updated.error ?? removed.error, row.table).toBeNull();
  expect([read.data, updated.data, removed.data], row.table).toEqual([[], [], []]);
  expect(inserted.error?.code, row.table).toBe('42501');
  const kept = await from(admin, row.table).select(row.keep).eq('id', row.id).single();
  const data = kept.data && !Array.isArray(kept.data) ? kept.data[row.keep] : undefined;
  expect(data, row.table).toBe(row.value);
}

// prettier-ignore
describe('本地 Supabase 仓库与 RLS', () => {
  if (!opened.db) {
    it.skip(opened.skip, () => {});
    return;
  }
  const db: LocalDb = opened.db;
  beforeAll(() => {
    server.close();
  });

  it('AC-09-2 AC-09-8 AC-09-9 AC-09-15 AC-09-40 真库与内存同一组步骤，且 job_card check 不返回 23514', async () => {
    await withUsers(
      db,
      async ({ admin }) => {
        const seeded = await from(admin, 'job_card').insert([
          { id: CARD, user_id: USER, title: '数据开发', company: '老己', jd_text: JD },
          { id: GONE, user_id: USER, title: '已删', jd_text: JD, deleted_at: new Date().toISOString() },
          { id: FOREIGN, user_id: OTHER, title: '别人的卡', jd_text: JD, breakdown_json: { summary: '别动' } },
        ]);
        expect(seeded.error).toBeNull();
        let t = Date.parse('2026-10-28T00:00:00.000Z');
        const memory = new MemoryJobCardRepo(() => new Date((t += 1000)));
        for (const id of [CARD, GONE, FOREIGN]) {
          const row = await admin.from('job_card').select(JOB_CARD_COLS).eq('id', id).single();
          if (row.error || !row.data) throw new Error(`job_card ${row.error?.code ?? 'missing'}`);
          memory.rows.set(id, structuredClone(row.data) as JobCardRow);
        }
        const repo = new SupabaseJobCardRepo(admin);
        const live = await script(repo);
        const shadow = await script(memory);
        const touch = live['questions-touch'] as JobCardRow;
        const zero = live['plan-progress-zero'] as JobCardRow;
        expect(String(touch.updated_at) > String(zero.updated_at)).toBe(true);
        expect(calm(live)).toEqual(calm(shadow));
        const basis = await repo.create({
          user_id: USER,
          title: '😀'.repeat(50),
          jd_text: JD,
          company: '司'.repeat(50),
          self_intro: '我'.repeat(500),
        });
        const cases: Array<[MatchBasis, number | null, MatchConfidence | null, string, StepStatus]> = [
          ['kb', 40, 'low', 'generating', st({ breakdown: 'ok', match: 'ok' })],
          ['self', 30, 'low', 'generating', st({ breakdown: 'ok', match: 'ok' })],
          ['none', null, null, 'partial', st({ breakdown: 'ok', match: 'skipped', plan: 'skipped' })],
        ];
        for (const [basisName, score, confidence, status, step] of cases) {
          const row = await repo.applyMatch(USER, basis.id, {
            step_status: step, match_score: score, match_basis: basisName, confidence,
            match_json: score == null ? null : { score, basis: basisName }, last_error: null,
          });
          expect(row).toMatchObject({ match_basis: basisName, analyze_status: status });
        }
        const done = await repo.applyPlan(USER, basis.id, {
          step_status: st({ breakdown: 'ok', match: 'ok', plan: 'ok' }),
          plan_json: { checklist: [], strategy: [] }, progress: 100,
        });
        expect(done).toMatchObject({ analyze_status: 'ready', progress: 100 });
      },
      { a: USER, b: OTHER },
    );
  }, 30_000);

  it('AC-12-4 真库大纲 3–30 可写，越界 400，跨用户不可见', async () => {
    await withUsers(db, async ({ admin, a, b }) => {
      const seeded = await admin.from('ppt_template').upsert({ id: 'candy_purple', name: '糖果紫', is_active: true });
      expect(seeded.error).toBeNull();
      const conv = await admin.from('conversation').insert({ user_id: a.id, type: 'reading' }).select('id').single();
      if (conv.error || !conv.data) throw new Error(`conversation ${conv.error?.code ?? 'missing'}`);
      const repo = new SupabasePptProjectRepo(admin);
      const cid = conv.data.id;
      const deny = (outline: ReturnType<typeof pages>) =>
        expect(repo.create({ user_id: a.id, conversation_id: cid, outline })).rejects.toMatchObject(range);
      await deny(pages(2));
      await deny(pages(31));
      expect(await repo.list(a.id)).toEqual([]);
      const created = await repo.create({ user_id: a.id, conversation_id: cid });
      expect(created).toMatchObject({
        template_id: null,
        templateSelected: false,
        status: 'draft',
        outline: null,
        file_key: null,
        user_id: a.id,
      });
      const outline = pages(3);
      await repo.update(a.id, created.id, { outline });
      outline[0]!.title = '改输入';
      expect((await repo.get(a.id, created.id))?.outline?.[0]?.title).toBe('第1页');
      expect((await repo.update(a.id, created.id, { outline: pages(30) }))?.outline).toHaveLength(30);
      await expect(repo.update(a.id, created.id, { outline: pages(2) })).rejects.toMatchObject(range);
      await expect(repo.update(a.id, created.id, { outline: pages(31) })).rejects.toMatchObject(range);
      expect(await repo.get(b.id, created.id)).toBeNull();
      expect(await repo.update(b.id, created.id, { error: 'ppt.failed', outline: pages(3) })).toBeNull();
      expect((await repo.get(a.id, created.id))?.outline).toHaveLength(30);
      expect((await repo.get(a.id, created.id))?.error).toBeNull();
      expect(await repo.update(a.id, created.id, { template_id: 'candy_purple' })).toMatchObject({ templateSelected: true });
      expect(await repo.update(a.id, created.id, { template_id: null })).toMatchObject({ templateSelected: false });
      const key = `${a.id}/${created.id}.pptx`;
      const filed = await repo.update(a.id, created.id, {
        file_key: key, file_expires_at: '2026-11-27T00:00:00.000Z', download_url_expires_at: '2026-11-04T00:00:00.000Z',
        status: 'succeeded', stale_flags: { generate: true }, error: 'ppt.failed',
      });
      expect(filed).toMatchObject({ file_key: key, status: 'succeeded', stale_flags: { generate: true }, error: 'ppt.failed' });
      expect(Date.parse(filed?.file_expires_at ?? '')).toBe(Date.parse('2026-11-27T00:00:00.000Z'));
      expect(JSON.stringify(filed)).not.toContain('"bytes"');
      const second = await repo.create({ user_id: a.id, conversation_id: cid });
      await repo.update(a.id, created.id, { status: 'failed' });
      expect((await repo.list(a.id)).map((row) => row.id)).toEqual([created.id, second.id]);
      expect(await repo.list(b.id)).toEqual([]);
    });
  }, 30_000);

  it('AC-G-5 用户 B 的 JWT 不能读写用户 A 的 job_card、ppt_project、upload_file', async () => {
    await withUsers(db, async ({ admin, a, b }) => {
      const card = await a.client.from('job_card').insert({ user_id: a.id, title: '数据开发', jd_text: JD }).select('id').single();
      const conv = await a.client.from('conversation').insert({ user_id: a.id, type: 'reading' }).select('id').single();
      const project = await a.client.from('ppt_project').insert({ user_id: a.id, conversation_id: conv.data?.id }).select('id').single();
      const file = await a.client.from('upload_file').insert({ user_id: a.id, filename: 'a.pdf', mime: 'application/pdf', size: 4, storage_key: `${a.id}/${crypto.randomUUID()}.pdf` }).select('id').single();
      expect(card.error ?? conv.error ?? project.error ?? file.error).toBeNull();
      const stolen = `${a.id}/${crypto.randomUUID()}.pdf`;
      await denied(b.client, admin, { table: 'job_card', id: card.data?.id ?? '', patch: { title: '被改' }, insert: { user_id: a.id, title: '偷卡', jd_text: JD }, keep: 'title', value: '数据开发' });
      await denied(b.client, admin, { table: 'ppt_project', id: project.data?.id ?? '', patch: { error: '被改' }, insert: { user_id: a.id, conversation_id: conv.data?.id, error: 'stolen' }, keep: 'error', value: null });
      await denied(b.client, admin, { table: 'upload_file', id: file.data?.id ?? '', patch: { filename: '被改.pdf' }, insert: { user_id: a.id, filename: 'stolen.pdf', mime: 'application/pdf', size: 4, storage_key: stolen }, keep: 'filename', value: 'a.pdf' });
      const own = await a.client.from('job_card').select('id').eq('id', card.data?.id ?? '');
      expect(own.data?.map((item) => item.id)).toEqual([card.data?.id]);
    });
  }, 30_000);

  it('rate_limit_hit 连续两次后 count 为 2', async () => {
    const admin = serviceClient(db);
    const key = `q2905:${crypto.randomUUID()}`;
    const args = { p_key: key, p_limit: 2, p_window_sec: 3600 };
    const take = async () => {
      const result = await admin.rpc('rate_limit_hit', args);
      if (result.error) throw new Error(`rate_limit_hit ${result.error.code ?? 'failed'}`);
      const raw = Array.isArray(result.data) ? result.data[0] : result.data;
      return raw as { ok: boolean; retry_after: number };
    };
    expect(await take()).toEqual({ ok: true, retry_after: 0 });
    expect(await take()).toEqual({ ok: true, retry_after: 0 });
    const counted = await admin
      .from('rate_limit_counter')
      .select('count')
      .eq('key', key)
      .maybeSingle();
    expect(counted.error).toBeNull();
    expect(counted.data?.count).toBe(2);
  }, 30_000);
});
