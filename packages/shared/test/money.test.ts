import { describe, expect, it } from 'vitest';
import { allocate, D, dec, money, qty, unitCost } from '../src/money';

const sum = (parts: string[]) => parts.reduce((s, p) => s.plus(p), new D(0)).toFixed(2);

describe('rounding is half-up at fixed precision', () => {
  it.each([
    ['0.005', '0.01'],
    ['0.004', '0.00'],
    ['2.675', '2.68'],
    ['-2.675', '-2.68'],
    ['1420', '1420.00'],
  ])('money(%s) = %s', (input, out) => expect(money(input)).toBe(out));
  it('qty and unit cost precision', () => {
    expect(qty('1.0005')).toBe('1.001');
    expect(unitCost('1505.12345')).toBe('1505.1235');
  });
  it('0.1 + 0.2 is exactly 0.3 (no float drift)', () => expect(money(dec('0.1').plus('0.2'))).toBe('0.30'));
  it.each(['1e3', ' 12', '12,5', '', 'NaN', '12.'])('rejects non-decimal string %j', (s) =>
    expect(() => dec(s)).toThrow('not a decimal string'),
  );
});

describe('allocate (largest remainder)', () => {
  it('splits 100.00 three ways and the parts sum exactly', () => {
    const parts = allocate('100.00', ['1', '1', '1']);
    expect(parts).toEqual(['33.34', '33.33', '33.33']); // tie -> lowest index gets the extra cent
    expect(sum(parts)).toBe('100.00');
  });
  it('gives leftover cents to the largest remainders', () => {
    // exact cents: 1000*0.335=335.0? use weights giving remainders .6/.3/.1
    const parts = allocate('0.10', ['6', '3', '1']); // 6c, 3c, 1c exact
    expect(parts).toEqual(['0.06', '0.03', '0.01']);
    const p2 = allocate('0.10', ['1', '1', '1']); // 3.33.. each -> 4,3,3
    expect(p2).toEqual(['0.04', '0.03', '0.03']);
    const p3 = allocate('1.00', ['2', '3', '2']); // 28.57, 42.857, 28.57 -> floors 28,42,28 = 98; rems .571,.857,.571
    expect(p3).toEqual(['0.29', '0.43', '0.28']);
  });
  it('allocation by value: 5,000.00 transport over lines worth 60,000 and 30,000', () => {
    expect(allocate('5000.00', ['60000.00', '30000.00'])).toEqual(['3333.33', '1666.67']);
  });
  it('zero weights receive nothing; zero total gives zeros', () => {
    expect(allocate('10.00', ['0', '5'])).toEqual(['0.00', '10.00']);
    expect(allocate('0.00', ['1', '2'])).toEqual(['0.00', '0.00']);
  });
  it('always sums to the total over many random cases', () => {
    let seed = 42;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    for (let n = 0; n < 500; n++) {
      const total = (Math.floor(rnd() * 10_000_000) / 100).toFixed(2);
      const weights = Array.from({ length: 1 + Math.floor(rnd() * 8) }, () => (rnd() * 1000).toFixed(3));
      if (weights.every((w) => Number(w) === 0)) continue;
      expect(sum(allocate(total, weights))).toBe(dec(total).toFixed(2));
    }
  });
  it.each([
    [['1.001', ['1']], 'at most 2 decimal places'],
    [['-1.00', ['1']], 'total must be >= 0'],
    [['1.00', []], 'no weights'],
    [['1.00', ['-1', '2']], 'weights must be >= 0'],
    [['1.00', ['0', '0']], 'weights sum to zero'],
  ] as [[string, string[]], string][])('rejects bad input %j', ([t, w], msg) =>
    expect(() => allocate(t, w)).toThrow(msg),
  );
});
