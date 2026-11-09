import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test as base, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const URL = 'http://127.0.0.1:55321';
const MAIL = 'http://127.0.0.1:55324';
const PREFIX = process.env.T81_ACCOUNT_PREFIX ?? 't81-02';
const LIKE = `${PREFIX}-%@example.test`;
const budgetPath = join(tmpdir(), `${PREFIX}-otp-budget.json`);
const perAddress = Boolean(process.env.T81_ACCOUNT_PREFIX);

type Db = SupabaseClient;
type Ledger = {
  onboarded: boolean;
  entries: number;
  entryId: string;
  jobsSucceeded: number;
  exportUsed: number;
  exportReserved: number;
};
type Prepared = {
  email: string;
  sendAllowed: () => Promise<void>;
  releaseSend: () => void;
  newestCode: (sinceMs: number) => Promise<string>;
  mailIds: () => string[];
  ledger: (title: string, body: string) => Promise<Ledger>;
};

function admin(): Db {
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
  if (process.env.SUPABASE_URL !== URL || !service) throw new Error('local supabase env missing');
  return createClient(URL, service, { auth: { persistSession: false, autoRefreshToken: false } });
}

function stamps(): number[] {
  try {
    const raw = JSON.parse(readFileSync(budgetPath, 'utf8')) as unknown;
    if (!Array.isArray(raw)) return [];
    const now = Date.now();
    return raw.filter((item): item is number => typeof item === 'number' && now - item < 3_600_000);
  } catch {
    return [];
  }
}

function writeStamps(values: number[]) {
  writeFileSync(budgetPath, JSON.stringify(values));
}

// prettier-ignore
function addressMap(): Record<string, number[]> {
  try {
    const raw = JSON.parse(readFileSync(budgetPath, 'utf8')) as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const now = Date.now(), out: Record<string, number[]> = {};
    for (const [key, value] of Object.entries(raw)) {
      const kept = Array.isArray(value) ? value.filter((item): item is number => typeof item === 'number' && now - item < 3_600_000) : [];
      if (kept.length) out[key] = kept;
    }
    return out;
  } catch { return {}; }
}

async function recentSends(db: Db, email?: string): Promise<number> {
  const since = new Date(Date.now() - 3_600_000).toISOString();
  const built = db
    .from('otp_send_log')
    .select('id', { count: 'exact', head: true })
    .like('email', LIKE)
    .eq('success', true)
    .gte('created_at', since);
  const { count, error } = await (email ? built.eq('email', email) : built);
  if (error) throw new Error('otp budget read failed');
  return count ?? 0;
}

function addresses(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const addr = row.Address ?? row.address;
    if (typeof addr === 'string') out.push(addr.toLowerCase());
  }
  return out;
}

async function mailList(email: string) {
  const res = await fetch(`${MAIL}/api/v1/search?query=${encodeURIComponent(`to:${email}`)}`);
  if (!res.ok) throw new Error(`mailpit search ${res.status}`);
  const body = (await res.json()) as { messages?: unknown[] };
  const hits: { id: string; created: number; to: string[] }[] = [];
  for (const item of body.messages ?? []) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const id = typeof row.ID === 'string' ? row.ID : '';
    const created = Date.parse(typeof row.Created === 'string' ? row.Created : '');
    if (id && Number.isFinite(created)) hits.push({ id, created, to: addresses(row.To) });
  }
  return hits;
}

async function readCode(id: string, email: string): Promise<string> {
  const res = await fetch(`${MAIL}/api/v1/message/${encodeURIComponent(id)}`);
  if (!res.ok) throw new Error(`mailpit message ${res.status}`);
  const body = (await res.json()) as { Text?: unknown; HTML?: unknown; To?: unknown };
  if (!addresses(body.To).includes(email)) throw new Error('mailpit recipient mismatch');
  const text = `${typeof body.Text === 'string' ? body.Text : ''}\n${
    typeof body.HTML === 'string' ? body.HTML : ''
  }`;
  const found = [...new Set(text.match(/(?<!\d)\d{6}(?!\d)/g) ?? [])];
  if (found.length !== 1 || !found[0]) throw new Error('otp unreadable');
  return found[0];
}

async function ourUsers(db: Db): Promise<string[]> {
  const ids: string[] = [];
  for (let page = 1; page <= 10; page += 1) {
    const listed = await db.auth.admin.listUsers({ page, perPage: 200 });
    if (listed.error) throw new Error('list users failed');
    for (const user of listed.data.users) {
      const email = user.email?.toLowerCase() ?? '';
      if (email.startsWith(`${PREFIX}-`) && email.endsWith('@example.test')) ids.push(user.id);
    }
    if (listed.data.users.length < 200) break;
  }
  return ids;
}

// prettier-ignore
async function sweep(seenMail: string[]): Promise<Record<string, number>> {
  const db = admin();
  const users = await ourUsers(db);
  const extra: Record<string, number> = {};
  if (users.length) {
    for (const table of ['llm_call_log', 'event'] as const) {
      const dropped = await db.from(table).delete({ count: 'exact' }).in('user_id', users);
      if (dropped.error) throw new Error(`cleanup ${table} failed`);
      extra[table] = dropped.count ?? 0;
    }
  }
  let storage = 0;
  for (const userId of users) {
    for (const bucket of ['exports', 'uploads', 'ppt'] as const) {
    const listed = await db.storage.from(bucket).list(userId);
    if (listed.error) throw new Error('storage list failed');
    const paths = (listed.data ?? []).flatMap((file) => (file.id ? [`${userId}/${file.name}`] : []));
    if (paths.length) {
      const removed = await db.storage.from(bucket).remove(paths);
      if (removed.error) throw new Error('storage remove failed');
      storage += paths.length;
    }
    }
    const deleted = await db.auth.admin.deleteUser(userId);
    if (deleted.error) throw new Error('delete user failed');
  }
  const counts: Record<string, number> = { users: users.length, storage, ...extra };
  for (const table of ['invite_whitelist', 'otp_send_log', 'otp_verify_attempt'] as const) {
    const { count, error } = await db.from(table).delete({ count: 'exact' }).like('email', LIKE);
    if (error) throw new Error(`cleanup ${table} failed`);
    counts[table] = count ?? 0;
  }
  counts.messages = 0;
  if (seenMail.length) {
    const res = await fetch(`${MAIL}/api/v1/messages`, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ids: seenMail }),
    });
    if (res.ok) counts.messages = seenMail.length;
  }
  return counts;
}

async function prepare(): Promise<Prepared> {
  const db = admin();
  const ping = await fetch(`${MAIL}/api/v1/info`);
  if (!ping.ok) throw new Error(`mailpit info ${ping.status}`);
  const email = `${PREFIX}-${crypto.randomUUID().replaceAll('-', '').slice(0, 8)}@example.test`;
  // prettier-ignore
  const inserted = await db.from('invite_whitelist').insert({ email, note: PREFIX === 't81-02' ? 'T81-02' : 'T81-08' });
  if (inserted.error) throw new Error('whitelist insert failed');
  const seen = new Set<string>();
  return {
    email,
    mailIds: () => [...seen],
    // prettier-ignore
    async sendAllowed() {
      if (perAddress) {
        const map = addressMap(), mine = map[email] ?? [];
        const dbCount = await recentSends(db, email);
        if (mine.length >= 2 || dbCount >= 2) throw new Error(`otp budget file=${mine.length} db=${dbCount}`);
        map[email] = [...mine, Date.now()];
        writeFileSync(budgetPath, JSON.stringify(map));
        return;
      }
      const fileCount = stamps().length;
      const dbCount = await recentSends(db);
      if (fileCount >= 2 || dbCount >= 2) {
        throw new Error(`otp budget file=${fileCount} db=${dbCount}`);
      }
      const next = stamps();
      next.push(Date.now());
      writeStamps(next);
    },
    releaseSend() {
      if (perAddress) {
        const map = addressMap();
        map[email]?.pop();
        if (!map[email]?.length) delete map[email];
        writeFileSync(budgetPath, JSON.stringify(map));
        return;
      }
      const next = stamps();
      next.pop();
      writeStamps(next);
    },
    async newestCode(sinceMs: number) {
      const deadline = Date.now() + 20_000;
      while (Date.now() < deadline) {
        const hit = (await mailList(email))
          .filter(
            (item) =>
              item.to.includes(email) && item.created >= sinceMs - 3_000 && !seen.has(item.id),
          )
          .sort((a, b) => b.created - a.created)[0];
        if (hit) {
          seen.add(hit.id);
          return readCode(hit.id, email);
        }
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      throw new Error('otp unread');
    },
    async ledger(title, body) {
      const profile = await db
        .from('profile')
        .select('id,onboarded')
        .eq('email', email)
        .maybeSingle();
      if (profile.error || !profile.data?.id) throw new Error('profile missing');
      const userId = profile.data.id as string;
      const entries = await db
        .from('entry')
        .select('id,title,content_md')
        .eq('user_id', userId)
        .is('deleted_at', null);
      if (entries.error) throw new Error('entry read failed');
      const rows = entries.data ?? [];
      const match = rows.filter((row) => row.title === title && row.content_md === body);
      if (match.length !== 1) throw new Error(`entry match ${match.length}`);
      const jobs = await db.from('export_job').select('status').eq('user_id', userId);
      if (jobs.error) throw new Error('export job read failed');
      const usage = await db
        .from('quota_usage')
        .select('used,reserved')
        .eq('user_id', userId)
        .eq('key', 'export_daily');
      if (usage.error) throw new Error('quota read failed');
      const sum = (key: 'used' | 'reserved') =>
        (usage.data ?? []).reduce((total, row) => total + Number(row[key] ?? 0), 0);
      return {
        onboarded: profile.data.onboarded === true,
        entries: rows.length,
        entryId: String(match[0]?.id ?? ''),
        jobsSucceeded: (jobs.data ?? []).filter((row) => row.status === 'succeeded').length,
        exportUsed: sum('used'),
        exportReserved: sum('reserved'),
      };
    },
  };
}

export const test = base.extend<{ account: Prepared }>({
  account: async ({}, run, info) => {
    let account: Prepared | null = null;
    try {
      account = await prepare();
      await run(account);
    } finally {
      try {
        const counts = await sweep(account?.mailIds() ?? []);
        info.annotations.push({ type: 'cleanup', description: JSON.stringify(counts) });
        if (perAddress) console.log(`T81-08-cleanup ${JSON.stringify(counts)}`);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'cleanup failed';
        info.annotations.push({ type: 'cleanup', description: message });
        if (account) throw error;
      }
    }
  },
});

export { expect };
