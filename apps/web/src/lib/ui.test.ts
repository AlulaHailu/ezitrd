import { describe, expect, it } from 'vitest';
import { fmtDec, fmtMoney, trimDec } from './ui';

describe('decimal display helpers', () => {
  it('trimDec drops extra trailing zeros, keeps minDp, never rounds', () => {
    expect(trimDec('8.5000', 2)).toBe('8.50');
    expect(trimDec('8.5050', 2)).toBe('8.505');
    expect(trimDec('100.000000')).toBe('100');
    expect(trimDec('15.0000')).toBe('15');
    expect(trimDec('7.2500')).toBe('7.25');
    expect(trimDec('12', 2)).toBe('12.00');
    expect(trimDec('0.0000', 2)).toBe('0.00');
    expect(trimDec('-3.100')).toBe('-3.1');
  });

  it('fmtDec adds thousands separators', () => {
    expect(fmtDec('1234567.8900', 2)).toBe('1,234,567.89');
    expect(fmtDec('56.500000')).toBe('56.5');
    expect(fmtDec('')).toBe('—');
    expect(fmtDec(null)).toBe('—');
  });

  it('fmtMoney is unchanged', () => {
    expect(fmtMoney('2100.5')).toBe('2,100.50');
  });
});
