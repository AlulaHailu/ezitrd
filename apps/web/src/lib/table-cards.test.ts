import { describe, expect, it } from 'vitest';
import { cellLabels } from './table-cards';

describe('cellLabels (D-155 step 2: each cell gets its column name)', () => {
  const head = [
    { text: 'Number', span: 1 },
    { text: 'Status', span: 1 },
    { text: 'Total', span: 1 },
  ];

  it('one label per cell, in column order', () => {
    expect(cellLabels(head, [1, 1, 1])).toEqual(['Number', 'Status', 'Total']);
  });

  it('a header cell spanning two columns names both; a body cell spanning two takes the first name', () => {
    const wide = [
      { text: 'Item', span: 2 },
      { text: 'Qty', span: 1 },
    ];
    expect(cellLabels(wide, [1, 1, 1])).toEqual(['Item', 'Item', 'Qty']);
    expect(cellLabels(head, [2, 1])).toEqual(['Number', 'Total']);
  });

  it('a cell across the whole row (empty list, totals note) has no label', () => {
    expect(cellLabels(head, [3])).toEqual(['']);
  });

  it('more cells than headers: the extra cells have no label', () => {
    expect(cellLabels(head, [1, 1, 1, 1])).toEqual(['Number', 'Status', 'Total', '']);
  });

  it('header text is trimmed and inner spaces are folded', () => {
    expect(cellLabels([{ text: '  Still\n   owed ', span: 1 }], [1])).toEqual(['Still owed']);
  });
});
