import { describe, expect, it } from 'vitest';
import { shanghaiDate, shanghaiDayEnd, systemClock } from '@/server/kb/clock';

describe('clock', () => {
  it('systemClock returns current time', () => {
    const d = systemClock.now();
    expect(Math.abs(d.getTime() - Date.now())).toBeLessThan(1000);
  });
  it('shanghaiDate rolls over at 16:00 UTC', () => {
    expect(shanghaiDate(new Date('2026-10-23T15:59:59Z'))).toBe('2026-10-23');
    expect(shanghaiDate(new Date('2026-10-23T16:00:00Z'))).toBe('2026-10-24');
  });
  it('shanghaiDayEnd is next Shanghai midnight in UTC', () => {
    expect(shanghaiDayEnd('2026-10-23')).toBe('2026-10-23T16:00:00.000Z');
  });
});
