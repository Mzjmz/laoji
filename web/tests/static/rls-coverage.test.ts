import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

/**
 * AC-G-6 CI 侧：解析 supabase/migrations/*.sql。
 * 每张 create table 必须 enable row level security，并且至少一条 create policy。
 * 仅 service_role、迁移写明不建策略的表进白名单，并带原因。不写迁移。
 */

type RlsGap = { table: string; missingRls: boolean; missingPolicy: boolean };
type ServerOnlyTable = { table: string; reason: string };
type RlsReport = {
  tables: string[];
  rls: string[];
  policies: Record<string, string[]>;
  gaps: RlsGap[];
};
type PolicyEvent = { at: number; op: 'add' | 'drop'; table: string; policy: string };

const MIGRATIONS = path.resolve(__dirname, '../../../supabase/migrations');

/** 迁移正文写明无策略、仅 service_role。缺 RLS 仍然算缺口。空原因不算白名单。 */
const SERVER_ONLY: readonly ServerOnlyTable[] = [
  { table: 'system_config', reason: '敏感配置，0004/0005 写明不建策略，仅 service_role' },
  { table: 'invite_whitelist', reason: '邀请白名单只有 service_role 能读，0005 无策略并 revoke' },
  { table: 'otp_verify_attempt', reason: '验证码尝试计数，0005 无策略，仅 service_role' },
  { table: 'otp_send_log', reason: '发码日志，0005 注明无策略，仅 service_role' },
  { table: 'llm_call_log', reason: '模型调用日志，0005 注明无策略，仅 service_role' },
  { table: 'quota_warn_log', reason: '配额告警日志，0006 注明无策略，仅 service_role' },
  { table: 'test_config_override', reason: '测试配置覆盖，0008 注明不建策略，仅 service_role' },
  { table: 'rate_limit_counter', reason: '限流计数，0008 注明不建策略，仅 service_role' },
  {
    table: 'bridge_job',
    reason: '桥接任务仅 service_role，0019 写明不建策略并 revoke anon/authenticated',
  },
  { table: 'config_audit_log', reason: '配置审计，0024 不建策略，仅 service_role，只追加' },
  {
    table: 'chat_stop_intent',
    reason: '停止意图仅 service_role，0025 不建策略并 revoke anon/authenticated',
  },
];

const CREATE_TABLE =
  /\bcreate\s+table\s+(?:if\s+not\s+exists\s+)?(?:(?:"([^"]+)"|([A-Za-z_][\w$]*))\s*\.\s*)?(?:"([^"]+)"|([A-Za-z_][\w$]*))/gi;
const ENABLE_RLS =
  /\balter\s+table\s+(?:if\s+exists\s+|only\s+)?(?:(?:"([^"]+)"|([A-Za-z_][\w$]*))\s*\.\s*)?(?:"([^"]+)"|([A-Za-z_][\w$]*))\s+enable\s+row\s+level\s+security\b/gi;
const CREATE_POLICY =
  /\bcreate\s+policy\s+(?:if\s+not\s+exists\s+)?(?:"([^"]+)"|([A-Za-z_][\w$]*))\s+on\s+(?:(?:"([^"]+)"|([A-Za-z_][\w$]*))\s*\.\s*)?(?:"([^"]+)"|([A-Za-z_][\w$]*))/gi;
const DROP_POLICY =
  /\bdrop\s+policy\s+(?:if\s+exists\s+)?(?:"([^"]+)"|([A-Za-z_][\w$]*))\s+on\s+(?:(?:"([^"]+)"|([A-Za-z_][\w$]*))\s*\.\s*)?(?:"([^"]+)"|([A-Za-z_][\w$]*))/gi;

function stripSqlComments(sql: string): string {
  let out = '';
  let i = 0;
  while (i < sql.length) {
    const c = sql[i] ?? '';
    const next = sql[i + 1] ?? '';
    if (c === '-' && next === '-') {
      const eol = sql.indexOf('\n', i);
      if (eol === -1) break;
      out += '\n';
      i = eol + 1;
      continue;
    }
    if (c === '/' && next === '*') {
      const end = sql.indexOf('*/', i + 2);
      out += ' ';
      i = end === -1 ? sql.length : end + 2;
      continue;
    }
    if (c === "'") {
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === "'" && sql[j + 1] === "'") {
          j += 2;
          continue;
        }
        if (sql[j] === "'") {
          j += 1;
          break;
        }
        j += 1;
      }
      out += sql.slice(i, j);
      i = j;
      continue;
    }
    out += c;
    i += 1;
  }
  return out;
}

/** 把字符串内容换成空白，避免字面量里的 create table 被当成建表。长度不变，便于和原文对齐。 */
function blankSqlStrings(sql: string): string {
  let out = '';
  let i = 0;
  while (i < sql.length) {
    if (sql[i] !== "'") {
      out += sql[i] ?? '';
      i += 1;
      continue;
    }
    out += "'";
    i += 1;
    while (i < sql.length) {
      if (sql[i] === "'" && sql[i + 1] === "'") {
        out += '  ';
        i += 2;
        continue;
      }
      if (sql[i] === "'") {
        out += "'";
        i += 1;
        break;
      }
      out += sql[i] === '\n' ? '\n' : ' ';
      i += 1;
    }
  }
  return out;
}

function matchAll(re: RegExp, text: string): RegExpMatchArray[] {
  re.lastIndex = 0;
  return [...text.matchAll(re)];
}

function sqlIdent(quoted: string | undefined, bare: string | undefined): string | null {
  if (quoted !== undefined) return quoted;
  if (bare !== undefined) return bare.toLowerCase();
  return null;
}

function tableIdent(
  schemaQ: string | undefined,
  schemaB: string | undefined,
  nameQ: string | undefined,
  nameB: string | undefined,
): string | null {
  const name = sqlIdent(nameQ, nameB);
  if (!name) return null;
  const schema = sqlIdent(schemaQ, schemaB);
  if (schema && schema !== 'public') return `${schema}.${name}`;
  return name;
}

function pushName(list: string[], name: string | null): void {
  if (name && !list.includes(name)) list.push(name);
}

function quotedNames(list: string): string[] {
  const names: string[] = [];
  for (const match of list.matchAll(/'((?:[^']|'')*)'/g)) {
    const raw = match[1]?.replace(/''/g, "'");
    if (raw) names.push(raw.toLowerCase());
  }
  return names;
}

/**
 * 0005 用 foreach + execute format('%I_owner on %I') 建策略。
 * 按源码顺序记账：drop policy if exists 只删已经建过的名字（0013 先 drop 尚未存在的 export_job_select）。
 */
function policyEvents(stripped: string, blank: string): PolicyEvent[] {
  const events: PolicyEvent[] = [];
  const loops =
    /\bforeach\s+([A-Za-z_][\w$]*)\s+in\s+array\s+array\s*\[([^\]]*)\]([\s\S]*?)\bend\s+loop\b/gi;
  for (const loop of matchAll(loops, stripped)) {
    const variable = loop[1];
    const list = loop[2];
    const body = loop[3];
    const full = loop[0] ?? '';
    if (!variable || list === undefined || body === undefined) continue;
    const bodyAt = (loop.index ?? 0) + full.indexOf(']') + 1;
    const calls = /execute\s+format\s*\(\s*'((?:[^']|'')*)'\s*,([\s\S]*?)\)/gi;
    for (const call of matchAll(calls, body)) {
      const template = call[1]?.replace(/''/g, "'") ?? '';
      const args = call[2] ?? '';
      const shaped = /create\s+policy\s+%I([A-Za-z0-9_]*)\s+on\s+%I\b/i.exec(template);
      if (!shaped || !new RegExp(`\\b${variable}\\b`).test(args)) continue;
      const suffix = shaped[1] ?? '';
      const at = bodyAt + (call.index ?? 0);
      for (const table of quotedNames(list)) {
        events.push({ at, op: 'add', table, policy: `${table}${suffix}` });
      }
    }
  }
  for (const match of matchAll(CREATE_POLICY, blank)) {
    const policy = sqlIdent(match[1], match[2]);
    const table = tableIdent(match[3], match[4], match[5], match[6]);
    if (!policy || !table) continue;
    events.push({ at: match.index ?? 0, op: 'add', table, policy });
  }
  for (const match of matchAll(DROP_POLICY, blank)) {
    const policy = sqlIdent(match[1], match[2]);
    const table = tableIdent(match[3], match[4], match[5], match[6]);
    if (!policy || !table) continue;
    events.push({ at: match.index ?? 0, op: 'drop', table, policy });
  }
  return events;
}

function policyMap(events: PolicyEvent[]): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>();
  for (const event of [...events].sort((a, b) => a.at - b.at)) {
    const set = map.get(event.table) ?? new Set<string>();
    map.set(event.table, set);
    if (event.op === 'add') set.add(event.policy);
    else set.delete(event.policy);
  }
  return map;
}

/** 纯函数：只看传入 SQL。serverOnly 里 reason 为空的表不豁免策略。 */
export function assessRlsCoverage(sql: string, serverOnly: readonly ServerOnlyTable[]): RlsReport {
  const stripped = stripSqlComments(sql);
  const blank = blankSqlStrings(stripped);
  const tables: string[] = [];
  for (const match of matchAll(CREATE_TABLE, blank)) {
    pushName(tables, tableIdent(match[1], match[2], match[3], match[4]));
  }
  const rls: string[] = [];
  for (const match of matchAll(ENABLE_RLS, blank)) {
    pushName(rls, tableIdent(match[1], match[2], match[3], match[4]));
  }
  const named = policyMap(policyEvents(stripped, blank));
  const allowed = new Set(
    serverOnly.filter((row) => row.reason.trim().length > 0).map((row) => row.table),
  );
  const policies: Record<string, string[]> = {};
  const gaps: RlsGap[] = [];
  for (const table of tables) {
    const names = [...(named.get(table) ?? [])].sort();
    policies[table] = names;
    const missingRls = !rls.includes(table);
    const missingPolicy = names.length < 1 && !allowed.has(table);
    if (missingRls || missingPolicy) gaps.push({ table, missingRls, missingPolicy });
  }
  return { tables, rls, policies, gaps };
}

function readMigrations(dir = MIGRATIONS): string {
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.sql'))
    .sort()
    .map((name) => fs.readFileSync(path.join(dir, name), 'utf8'))
    .join('\n');
}

describe('AC-G-6 迁移 RLS 覆盖', () => {
  it('AC-G-6 夹具：没有 enable row level security 的表算缺口', () => {
    const sql = [
      'create table leaked (id uuid primary key);',
      'create table kept (id uuid primary key);',
      'alter table kept enable row level security;',
      'create policy kept_owner on kept for all to authenticated using (true);',
      '-- create table ghost (id uuid);',
      '/* create table shadow (id int); */',
      'create table system_config (key text);',
    ].join('\n');
    const report = assessRlsCoverage(sql, SERVER_ONLY);
    expect(report.tables).toEqual(['leaked', 'kept', 'system_config']);
    expect(report.gaps).toEqual([
      { table: 'leaked', missingRls: true, missingPolicy: true },
      { table: 'system_config', missingRls: true, missingPolicy: false },
    ]);
  });

  it('AC-G-6 夹具：白名单要有原因，动态策略和 drop policy 按最终结果计', () => {
    const sql = [
      'create table system_config (key text primary key);',
      'alter table system_config enable row level security;',
      'create table notes (id uuid);',
      'alter table notes enable row level security;',
      'create table export_job (id uuid);',
      'alter table export_job enable row level security;',
      'do $$ begin',
      "  foreach t in array array['export_job'] loop",
      "    execute format('create policy %I_owner on %I for all using (true)', t, t);",
      '  end loop; end $$;',
      'drop policy if exists export_job_owner on export_job;',
      'drop policy if exists export_job_select on export_job;',
      'create policy export_job_select on export_job for select using (true);',
    ].join('\n');
    const open = assessRlsCoverage(sql, [
      { table: 'system_config', reason: '仅 service_role' },
      { table: 'notes', reason: '   ' },
    ]);
    expect(open.gaps).toEqual([{ table: 'notes', missingRls: false, missingPolicy: true }]);
    const closed = assessRlsCoverage(sql, [
      { table: 'system_config', reason: '仅 service_role' },
      { table: 'notes', reason: '仅 service_role' },
    ]);
    expect(closed.gaps).toEqual([]);
    expect(closed.policies.export_job).toEqual(['export_job_select']);
    expect(closed.policies.system_config).toEqual([]);
  });

  it('AC-G-6 当前迁移每张 create table 都启用 RLS，且有策略或带原因的仅 service_role 白名单', () => {
    const report = assessRlsCoverage(readMigrations(), SERVER_ONLY);
    expect(report.tables.length).toBeGreaterThan(20);
    expect(report.tables).not.toContain('interview_session');
    expect(report.tables).not.toContain('interview_question');
    expect(report.tables).not.toContain('cost_alert_log');
    expect(report.gaps).toEqual([]);
    expect(report.rls).toEqual(expect.arrayContaining(report.tables));
    expect(report.policies.profile).toEqual(['profile_self']);
    expect(report.policies.space).toEqual(['space_owner']);
    expect(report.policies.export_job).toEqual(['export_job_select']);
    expect(report.policies.system_config).toEqual([]);
    const bare = report.tables.filter((table) => report.policies[table]?.length === 0).sort();
    expect(bare).toEqual(SERVER_ONLY.map((row) => row.table).sort());
    for (const row of SERVER_ONLY) {
      expect(row.reason.trim().length).toBeGreaterThan(0);
      expect(report.tables).toContain(row.table);
    }
  });
});
