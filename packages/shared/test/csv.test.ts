import { describe, expect, it } from 'vitest';
import { parseCsv } from '../src/csv';

describe('parseCsv', () => {
  it('reads a header and rows, trims cells, skips blank lines', () => {
    const r = parseCsv('sku, name\r\nA1, Screen\n\nA2,Battery\n');
    expect(r.headers).toEqual(['sku', 'name']);
    expect(r.rows).toEqual([
      { line: 2, cells: { sku: 'A1', name: 'Screen' } },
      { line: 4, cells: { sku: 'A2', name: 'Battery' } },
    ]);
  });

  it('handles quotes, commas and newlines inside quotes, and doubled quotes', () => {
    const r = parseCsv('name,notes\n"Kebede, Hardware","say ""hi""\nsecond line"\n');
    expect(r.rows[0]!.cells).toEqual({ name: 'Kebede, Hardware', notes: 'say "hi"\nsecond line' });
  });

  it('strips a UTF-8 BOM (Excel exports)', () => {
    expect(parseCsv('﻿sku\nX').headers).toEqual(['sku']);
  });

  it('header names are case-insensitive and lower-cased', () => {
    expect(parseCsv('SKU,Base_Unit\nx,pcs').headers).toEqual(['sku', 'base_unit']);
  });

  it('missing trailing cells are empty strings; extra cells are an error', () => {
    expect(parseCsv('a,b\n1').rows[0]!.cells).toEqual({ a: '1', b: '' });
    expect(() => parseCsv('a,b\n1,2,3')).toThrow(/line 2.*3 cells/);
  });

  it('rejects duplicate or empty headers, and an unclosed quote', () => {
    expect(() => parseCsv('a,A\n1,2')).toThrow(/duplicate/i);
    expect(() => parseCsv('a,,b\n1,2,3')).toThrow(/empty/i);
    expect(() => parseCsv('a\n"open')).toThrow(/quote/i);
  });

  it('rejects an empty file', () => {
    expect(() => parseCsv('   \n')).toThrow(/empty/i);
  });
});
