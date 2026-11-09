import { describe, expect, it } from 'vitest';
import {
  SQL_SLOT_PORT,
  TRIAL_PORTS,
  assertInspectPort,
  isTrialPort,
  resolveInspectTarget,
  type PortIo,
} from '../db/inspect-slot';

const boom: PortIo = {
  listIds() {
    throw new Error('docker');
  },
  portsOf() {
    throw new Error('docker');
  },
};
const url = (port: number, db: string) => `postgresql://postgres@127.0.0.1:${port}/${db}`;
const hostPort = (port: string, extra = '') =>
  `{"5432/tcp":[{"HostIp":"127.0.0.1","HostPort":"${port}"}${extra}]}`;

describe('inspect 54329 slot', () => {
  it('54329 不是 5532x；未隔离拒绝且不读清单；隔离槽位只用注入结果', () => {
    expect(SQL_SLOT_PORT).toBe(54329);
    expect(isTrialPort(SQL_SLOT_PORT)).toBe(false);
    expect(TRIAL_PORTS).not.toContain(SQL_SLOT_PORT);
    for (const port of TRIAL_PORTS) {
      expect(() => assertInspectPort(port, { isolated: true, dbName: 'gate_slot' })).toThrow(/refuse port/);
    }
    const deny = (env: Record<string, string>, message: RegExp) => {
      expect(() => resolveInspectTarget(boom, env)).toThrow(message);
    };
    deny({ DB_URL: url(54329, 'be1test') }, /refuse db/);
    deny({ ISOLATED_DB: '1', DB_URL: url(54329, 'laoji_test') }, /refuse db/);
    deny({ DB_URL: url(55322, 'gate_slot') }, /refuse port/);
    const calls = { n: 0 };
    const io: PortIo = {
      listIds() {
        calls.n += 1;
        return ['trial', 'both', 'slot'];
      },
      portsOf(id) {
        calls.n += 1;
        if (id === 'trial') return hostPort('55322');
        if (id === 'both') return hostPort('54329', ',{"HostIp":"127.0.0.1","HostPort":"55321"}');
        return hostPort('54329');
      },
    };
    const isolated = (db: string) => ({ ISOLATED_DB: '1', DB_URL: url(54329, db) });
    expect(resolveInspectTarget(io, isolated('gate_slot'))).toEqual({ cid: 'slot', database: 'gate_slot' });
    expect(calls.n).toBeGreaterThan(0);
    expect(resolveInspectTarget(io, isolated('gate-slot')).database).toBe('gate-slot');
    expect(
      resolveInspectTarget(boom, { DB_URL: url(56122, 'postgres'), GATE_DB_CONTAINER: 'supabase_db_gate-fxprobe' }),
    ).toEqual({ cid: 'supabase_db_gate-fxprobe', database: 'postgres' });
    deny({ DB_URL: url(56122, 'postgres'), GATE_DB_CONTAINER: 'supabase_db_laoji' }, /refuse container/);
    expect(() => assertInspectPort(56099, { isolated: false, dbName: 'postgres' })).toThrow(/refuse port/);
  });
});
