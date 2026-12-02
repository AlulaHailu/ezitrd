import { describe, expect, it } from 'vitest';
import { addDays, nthWorkingDay } from './working-days';

// 2026-12-04 is a Friday, 2026-12-06 a Sunday.
describe('nthWorkingDay (the start day counts when it is a working day)', () => {
  it('skips the weekly rest day (Sunday): Fri, Sat, Mon = 3 working days', () => {
    expect(nthWorkingDay('2026-12-04', 3, 0, new Set())).toBe('2026-12-07');
  });
  it('skips a public holiday on top', () => {
    expect(nthWorkingDay('2026-12-04', 3, 0, new Set(['2026-12-05']))).toBe('2026-12-08'); // Fri, Mon, Tue
  });
  it('starts counting after a rest day when the period ends on one', () => {
    expect(nthWorkingDay('2026-12-06', 3, 0, new Set())).toBe('2026-12-09'); // Mon, Tue, Wed
  });
  it('0 working days = the day before the start (no grace)', () => {
    expect(nthWorkingDay('2026-12-04', 0, 0, new Set())).toBe('2026-12-03');
  });
  it('another rest day can be set', () => {
    expect(nthWorkingDay('2026-12-04', 2, 5, new Set())).toBe('2026-12-06'); // Friday is rest: Sat, Sun
  });
  it('addDays crosses month and year ends', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2028-03-01', -1)).toBe('2028-02-29');
  });
});
