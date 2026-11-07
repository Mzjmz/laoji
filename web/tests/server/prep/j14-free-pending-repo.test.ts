/**
 * j14_free_pending 只在「曾经 failed，随后写成带快照的 ok，且免费次数未用」时置 true。
 * claimJ14FreeRegen 是一次检查并置位，不先读再无条件写。
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MemoryJobCardRepo } from '@/server/prep/repo/memory';
import { SupabaseJobCardRepo } from '@/server/prep/repo/supabase';
import {
  j14FreePendingAfterEdit,
  type CardRedactFailReason,
  type CardRedactStatus,
  type JobCardRow,
} from '@/server/prep/repo/types';
import { OTHER, UID } from '../kb/helpers';

const ROOT = path.resolve(__dirname, '../../../..');
const JD = `负责离线数仓与指标口径。${'岗'.repeat(40)}`;
const SNAP = '熟悉 Hive 与指标口径，做过离线链路。';

function edit(
  row: JobCardRow,
  redact_status: CardRedactStatus,
  redact_fail_reason: CardRedactFailReason,
  resume_snapshot: string | null,
) {
  return {
    title: row.title,
    company: row.company,
    jd_text: row.jd_text,
    jd_file_id: row.jd_file_id,
    resume_file_id: row.resume_file_id,
    resume_snapshot,
    self_intro: row.self_intro,
    stale: row.stale,
    updated_at: row.updated_at,
    redact_status,
    redact_fail_reason,
  };
}

async function card(repo: MemoryJobCardRepo) {
  return repo.create({ user_id: UID, title: '数据开发', jd_text: JD });
}

describe('j14_free_pending 写入条件', () => {
  it('只有 failed 再换成非空 ok 快照，且免费次数未用，才返回 true', () => {
    const before = { redact_status: 'failed' as const, j14_free_regen_used: false };
    expect(j14FreePendingAfterEdit(before, { redact_status: 'ok', resume_snapshot: SNAP })).toBe(
      true,
    );
    expect(j14FreePendingAfterEdit(before, { redact_status: 'ok', resume_snapshot: '' })).toBe(
      false,
    );
    expect(j14FreePendingAfterEdit(before, { redact_status: 'ok', resume_snapshot: null })).toBe(
      false,
    );
    expect(
      j14FreePendingAfterEdit(before, { redact_status: 'failed', resume_snapshot: SNAP }),
    ).toBe(false);
    expect(
      j14FreePendingAfterEdit(
        { redact_status: 'ok', j14_free_regen_used: false },
        { redact_status: 'ok', resume_snapshot: SNAP },
      ),
    ).toBe(false);
    expect(
      j14FreePendingAfterEdit(
        { redact_status: null, j14_free_regen_used: false },
        { redact_status: 'ok', resume_snapshot: SNAP },
      ),
    ).toBe(false);
    expect(
      j14FreePendingAfterEdit(
        { redact_status: 'failed', j14_free_regen_used: true },
        { redact_status: 'ok', resume_snapshot: SNAP },
      ),
    ).toBe(false);
  });

  it('普通重传、失败重传、建卡即失败不置 pending；成功重传只置 true 且不清除', async () => {
    const repo = new MemoryJobCardRepo();
    const created = await card(repo);
    expect(created.j14_free_pending).toBe(false);
    const ordinary = repo.writeEdit(UID, created.id, edit(created, 'ok', null, SNAP));
    expect(ordinary?.j14_free_pending).toBe(false);

    const failed = repo.writeEdit(UID, created.id, edit(created, 'failed', 'model_error', SNAP));
    expect(failed?.j14_free_pending).toBe(false);
    const again = repo.writeEdit(UID, created.id, edit(created, 'failed', 'timeout', SNAP));
    expect(again?.j14_free_pending).toBe(false);

    const born = await repo.create({
      user_id: UID,
      title: '建卡即失败',
      jd_text: JD,
      redact_status: 'failed',
      redact_fail_reason: 'timeout',
    });
    expect(born.j14_free_pending).toBe(false);

    const granted = repo.writeEdit(UID, created.id, edit(created, 'ok', null, SNAP));
    expect(granted).toMatchObject({ j14_free_pending: true, j14_free_regen_used: false });
    const second = repo.writeEdit(UID, created.id, edit(created, 'failed', 'timeout', null));
    expect(second?.j14_free_pending).toBe(true);
    const kept = repo.writeEdit(UID, created.id, edit(created, 'ok', null, SNAP));
    expect(kept).toMatchObject({ j14_free_pending: true, j14_free_regen_used: false });

    const spent = await card(repo);
    const spentRow = repo.rows.get(spent.id);
    if (!spentRow) throw new Error('missing');
    spentRow.j14_free_regen_used = true;
    repo.writeEdit(UID, spent.id, edit(spent, 'failed', 'timeout', null));
    const blocked = repo.writeEdit(UID, spent.id, edit(spent, 'ok', null, SNAP));
    expect(blocked?.j14_free_pending).toBe(false);
  });
});

describe('claimJ14FreeRegen', () => {
  it('并发两次只有一个赢家，跨用户和软删不改标志', async () => {
    const repo = new MemoryJobCardRepo();
    const created = await card(repo);
    repo.writeEdit(UID, created.id, edit(created, 'failed', 'timeout', null));
    repo.writeEdit(UID, created.id, edit(created, 'ok', null, SNAP));
    const [first, second] = await Promise.all([
      repo.claimJ14FreeRegen(UID, created.id),
      repo.claimJ14FreeRegen(UID, created.id),
    ]);
    expect([first, second].sort()).toEqual([false, true]);
    expect(repo.rows.get(created.id)).toMatchObject({
      j14_free_regen_used: true,
      j14_free_pending: false,
      analyze_status: 'generating',
    });
    expect(await repo.claimJ14FreeRegen(UID, created.id)).toBe(false);

    const other = await card(repo);
    repo.writeEdit(UID, other.id, edit(other, 'failed', 'timeout', null));
    repo.writeEdit(UID, other.id, edit(other, 'ok', null, SNAP));
    expect(await repo.claimJ14FreeRegen(OTHER, other.id)).toBe(false);
    expect(repo.rows.get(other.id)).toMatchObject({
      j14_free_pending: true,
      j14_free_regen_used: false,
      analyze_status: 'none',
    });

    const gone = await card(repo);
    repo.writeEdit(UID, gone.id, edit(gone, 'failed', 'timeout', null));
    repo.writeEdit(UID, gone.id, edit(gone, 'ok', null, SNAP));
    await repo.delete(UID, gone.id);
    expect(await repo.claimJ14FreeRegen(UID, gone.id)).toBe(false);
    expect(repo.rows.get(gone.id)).toMatchObject({
      j14_free_pending: true,
      j14_free_regen_used: false,
    });
  });

  it('假 Supabase 只按条件更新一行，0 行时不改标志', async () => {
    const row = {
      id: 'card-1',
      user_id: UID,
      deleted_at: null as string | null,
      j14_free_pending: true,
      j14_free_regen_used: false,
      analyze_status: 'none',
    };
    const calls: { patch: Record<string, unknown>; filters: [string, unknown, string][] }[] = [];
    const chain = {
      eq(col: string, value: unknown) {
        calls[calls.length - 1]?.filters.push([col, value, 'eq']);
        return chain;
      },
      is(col: string, value: unknown) {
        calls[calls.length - 1]?.filters.push([col, value, 'is']);
        return chain;
      },
      select() {
        return chain;
      },
      maybeSingle() {
        const filters = calls[calls.length - 1]?.filters ?? [];
        const pass = filters.every(
          ([col, value]) => (row as Record<string, unknown>)[col] === value,
        );
        if (!pass) return Promise.resolve({ data: null, error: null });
        Object.assign(row, calls[calls.length - 1]?.patch);
        return Promise.resolve({ data: { id: row.id }, error: null });
      },
    };
    const db = {
      from() {
        return {
          update(patch: Record<string, unknown>) {
            calls.push({ patch, filters: [] });
            return chain;
          },
        };
      },
    };
    const repo = new SupabaseJobCardRepo(db as never);
    expect(await repo.claimJ14FreeRegen(UID, row.id)).toBe(true);
    expect(calls[0]).toEqual({
      patch: {
        j14_free_regen_used: true,
        j14_free_pending: false,
        analyze_status: 'generating',
      },
      filters: [
        ['id', row.id, 'eq'],
        ['user_id', UID, 'eq'],
        ['deleted_at', null, 'is'],
        ['j14_free_pending', true, 'eq'],
        ['j14_free_regen_used', false, 'eq'],
      ],
    });
    expect(row).toMatchObject({
      j14_free_regen_used: true,
      j14_free_pending: false,
      analyze_status: 'generating',
    });
    expect(await repo.claimJ14FreeRegen(UID, row.id)).toBe(false);
    expect(await repo.claimJ14FreeRegen(OTHER, row.id)).toBe(false);
  });
});

function sqlCode(file: string): string {
  return fs.readFileSync(file, 'utf8').replace(/--[^\n]*/g, '');
}

/** 资格写在行上。丢掉原来的仓库对象，只靠存下来的行再读，标志还在。 */
function storedTable(seed: Record<string, unknown>) {
  const rows = [structuredClone(seed)];
  const start = (op: 'select' | 'update', patch: Record<string, unknown> | null) => {
    const filters: [string, unknown, 'eq' | 'is'][] = [];
    const api = {
      eq(col: string, value: unknown) {
        filters.push([col, value, 'eq']);
        return api;
      },
      is(col: string, value: unknown) {
        filters.push([col, value, 'is']);
        return api;
      },
      select() {
        return api;
      },
      maybeSingle() {
        const hit = rows.filter((row) =>
          filters.every(([col, value, kind]) =>
            kind === 'is' ? row[col] == null && value == null : row[col] === value,
          ),
        );
        const target = hit[0];
        if (op === 'update' && target && patch) Object.assign(target, structuredClone(patch));
        return Promise.resolve({ data: target ? structuredClone(target) : null, error: null });
      },
    };
    return api;
  };
  return {
    from(table: string) {
      if (table !== 'job_card') throw new Error(table);
      return {
        select() {
          return start('select', null);
        },
        update(patch: Record<string, unknown>) {
          return start('update', patch);
        },
      };
    },
  };
}

describe('重新加载后资格仍在', () => {
  it('新建内存仓库后重新读卡，免费资格仍在', async () => {
    const first = new MemoryJobCardRepo();
    const created = await card(first);
    first.writeEdit(UID, created.id, edit(created, 'failed', 'timeout', null));
    const granted = first.writeEdit(UID, created.id, edit(created, 'ok', null, SNAP));
    expect(granted?.j14_free_pending).toBe(true);
    const stored = first.rows.get(created.id);
    if (!stored) throw new Error('missing');
    const second = new MemoryJobCardRepo();
    second.rows.set(stored.id, structuredClone(stored));
    expect(await second.get(UID, created.id)).toMatchObject({
      j14_free_pending: true,
      j14_free_regen_used: false,
      redact_status: 'ok',
    });
    expect(await second.claimJ14FreeRegen(UID, created.id)).toBe(true);
    expect(first.rows.get(created.id)?.j14_free_pending).toBe(true);
  });

  it('新建 Supabase 仓库后重新读卡，免费资格仍在', async () => {
    const id = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const seed = {
      id,
      user_id: UID,
      title: '数据开发',
      company: null,
      jd_text: JD,
      jd_file_id: null,
      resume_file_id: null,
      resume_snapshot: null,
      self_intro: null,
      stale: false,
      updated_at: '2026-11-07T00:00:00.000Z',
      redact_status: 'failed' as const,
      redact_fail_reason: 'timeout' as const,
      j14_free_pending: false,
      j14_free_regen_used: false,
      deleted_at: null,
      analyze_status: 'none',
    };
    const db = storedTable(seed);
    const first = new SupabaseJobCardRepo(db as never);
    const granted = await first.writeEdit(UID, id, edit(seed as JobCardRow, 'ok', null, SNAP));
    expect(granted).toMatchObject({ j14_free_pending: true, j14_free_regen_used: false });
    const second = new SupabaseJobCardRepo(db as never);
    expect(second).not.toBe(first);
    expect(await second.get(UID, id)).toMatchObject({
      j14_free_pending: true,
      j14_free_regen_used: false,
      redact_status: 'ok',
    });
    expect(await second.claimJ14FreeRegen(UID, id)).toBe(true);
    expect(await second.get(UID, id)).toMatchObject({
      j14_free_pending: false,
      j14_free_regen_used: true,
      analyze_status: 'generating',
    });
  });
});

describe('0021 迁移文本', () => {
  it('幂等加列且不回填，回滚只删这一列', () => {
    const dir = path.join(ROOT, 'supabase/migrations');
    const up = fs.readFileSync(path.join(dir, '0021_job_card_j14_free_pending.sql'), 'utf8');
    expect(up).toContain(
      'add column if not exists j14_free_pending boolean not null default false',
    );
    expect(up.toLowerCase()).not.toMatch(/\bupdate\s+job_card\b/);
    const down = fs.readFileSync(
      path.join(dir, 'down/0021_job_card_j14_free_pending.down.sql'),
      'utf8',
    );
    expect(down).toContain('drop column if exists j14_free_pending');
  });
});

describe('0022 迁移文本', () => {
  it('只按列收回客户端写权限，不新增函数或表，不改行', () => {
    const dir = path.join(ROOT, 'supabase/migrations');
    const names = fs.readdirSync(dir).filter((name) => name.endsWith('.sql'));
    expect([...names].sort().at(-1)).toBe('0022_job_card_j14_free_consume_grant.sql');
    const upPath = path.join(dir, '0022_job_card_j14_free_consume_grant.sql');
    const downPath = path.join(dir, 'down/0022_job_card_j14_free_consume_grant.down.sql');
    const up = sqlCode(upPath);
    const down = sqlCode(downPath);
    expect(up).toMatch(
      /revoke insert, update on table public\.job_card from public, anon, authenticated/i,
    );
    expect(up).toMatch(
      /grant insert \([\s\S]*?\), update \([\s\S]*?\) on table public\.job_card to anon, authenticated/i,
    );
    expect(up).not.toMatch(/j14_free_regen_used|j14_free_pending/);
    expect(up).not.toMatch(/\b(create|drop)\s+(or replace\s+)?(function|table|policy)\b/i);
    expect(up).not.toMatch(/\bupdate\s+public\.job_card\b/i);
    expect(down).toMatch(/grant insert, update on table public\.job_card to anon, authenticated/i);
    expect(down).not.toMatch(/j14_free_regen_used|j14_free_pending/);
    expect(down).not.toMatch(/\bupdate\s+(public\.)?job_card\b/i);
  });
});
