// Q13 / D-109: Ethiopian calendar conversion, including Pagume and leap-year edges.
import { describe, expect, it } from 'vitest';
import {
  daysInEthiopianMonth,
  formatEthiopian,
  isEthiopianLeapYear,
  toEthiopian,
  toGregorian,
} from '../src/ethiopic';

describe('known dates', () => {
  it.each([
    // Enkutatash (new year): 11 Sep, or 12 Sep after an Ethiopian leap year (2015 EC was one)
    ['2024-09-11', 2017, 1, 1],
    ['2023-09-12', 2016, 1, 1],
    ['2022-09-11', 2015, 1, 1],
    // last days: Pagume 6 only in a leap year
    ['2023-09-11', 2015, 13, 6],
    ['2024-09-10', 2016, 13, 5],
    ['2027-09-11', 2019, 13, 6],
    // Genna (Ethiopian Christmas) is 7 January: Tahsas 29, or Tahsas 28 in the year after a leap year
    ['2025-01-07', 2017, 4, 29],
    ['2024-01-07', 2016, 4, 28],
    // Gregorian leap day
    ['2024-02-29', 2016, 6, 21],
    ['2000-02-29', 1992, 6, 21],
  ])('%s = %i-%i-%i', (iso, year, month, day) => {
    expect(toEthiopian(iso)).toEqual({ year, month, day });
    expect(toGregorian({ year, month, day })).toBe(iso);
  });

  it('formats in English', () => {
    expect(formatEthiopian('2024-09-11')).toBe('Meskerem 1, 2017');
    expect(formatEthiopian('2023-09-11')).toBe('Pagume 6, 2015');
  });
});

describe('every day 1900-2100', () => {
  it('round-trips and advances exactly one Ethiopian day per Gregorian day', () => {
    let jsDay = Date.UTC(1900, 0, 1);
    const end = Date.UTC(2100, 11, 31);
    let prev = toEthiopian('1900-01-01');
    let count = 0;
    while (jsDay < end) {
      jsDay += 86_400_000;
      const iso = new Date(jsDay).toISOString().slice(0, 10);
      const e = toEthiopian(iso);
      expect(toGregorian(e)).toBe(iso);
      const last = prev.day === daysInEthiopianMonth(prev.year, prev.month);
      const expected = !last
        ? { ...prev, day: prev.day + 1 }
        : prev.month === 13
          ? { year: prev.year + 1, month: 1, day: 1 }
          : { year: prev.year, month: prev.month + 1, day: 1 };
      if (e.year !== expected.year || e.month !== expected.month || e.day !== expected.day) {
        throw new Error(`${iso}: got ${JSON.stringify(e)}, expected ${JSON.stringify(expected)}`);
      }
      prev = e;
      count++;
    }
    expect(count).toBe(73413);
  });
});

describe('invalid input', () => {
  it('refuses days that do not exist', () => {
    expect(isEthiopianLeapYear(2015)).toBe(true);
    expect(isEthiopianLeapYear(2016)).toBe(false);
    expect(() => toGregorian({ year: 2016, month: 13, day: 6 })).toThrow(RangeError);
    expect(() => toGregorian({ year: 2017, month: 14, day: 1 })).toThrow(RangeError);
    expect(() => toGregorian({ year: 2017, month: 1, day: 31 })).toThrow(RangeError);
    expect(() => toGregorian({ year: 2017, month: 1, day: 0 })).toThrow(RangeError);
    expect(() => toEthiopian('2023-02-29')).toThrow(RangeError);
    expect(() => toEthiopian('11/09/2024')).toThrow(RangeError);
  });
});
