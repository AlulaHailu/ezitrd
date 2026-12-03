// D-155 step 2: lists as cards on phones. Done once for every table, not table by table:
//   1. watchTables() gives each body cell a data-label with its column's heading (from the table's last header
//      row) and marks the table data-cards. It runs again whenever the page changes (new rows, language switch).
//   2. globals.css, below 720 px: a marked table shows each row as a card, each cell as "heading  value".
// Left alone: tables without a header row (short label/value tables, they fit) and tables marked
// data-keep-table (deliberately wide, e.g. a chart shown as a table; they scroll inside their own box).
// Only attributes are written; React keeps rendering the table as before.

export type HeadCell = { text: string; span: number };

/** The label for each body cell of one row, given the header cells and the body cells' column spans. */
export function cellLabels(head: HeadCell[], bodySpans: number[]): string[] {
  const columns: string[] = [];
  for (const h of head) {
    const text = h.text.replace(/\s+/g, ' ').trim();
    for (let i = 0; i < Math.max(1, h.span); i++) columns.push(text);
  }
  const labels: string[] = [];
  let col = 0;
  for (const span of bodySpans) {
    const s = Math.max(1, span);
    // A cell across the whole row is a message ("Nothing here yet"), not a value of one column.
    labels.push(s >= columns.length && columns.length > 1 ? '' : (columns[col] ?? ''));
    col += s;
  }
  return labels;
}

function labelTable(table: HTMLTableElement): void {
  const headRows = table.tHead?.rows;
  const headRow = headRows && headRows.length > 0 ? headRows[headRows.length - 1] : undefined;
  if (!headRow || table.hasAttribute('data-keep-table')) {
    table.removeAttribute('data-cards');
    return;
  }
  const head = Array.from(headRow.cells).map((c) => ({ text: c.textContent ?? '', span: c.colSpan }));
  const bodies = [...Array.from(table.tBodies), ...(table.tFoot ? [table.tFoot] : [])];
  for (const body of bodies) {
    for (const row of Array.from(body.rows)) {
      const cells = Array.from(row.cells);
      const labels = cellLabels(
        head,
        cells.map((c) => c.colSpan),
      );
      cells.forEach((cell, i) => {
        const label = labels[i] ?? '';
        if (cell.getAttribute('data-label') !== label) cell.setAttribute('data-label', label);
      });
    }
  }
  if (!table.hasAttribute('data-cards')) table.setAttribute('data-cards', '');
}

function labelAll(root: ParentNode): void {
  root.querySelectorAll('table.tbl, table.adm-table').forEach((t) => labelTable(t as HTMLTableElement));
}

/** Label every list table under root now and after every change; returns the stop function. */
export function watchTables(root: HTMLElement): () => void {
  labelAll(root);
  let pending = 0;
  const observer = new MutationObserver(() => {
    if (pending) return;
    pending = requestAnimationFrame(() => {
      pending = 0;
      labelAll(root);
    });
  });
  // Attributes are not watched: our own data-label writes must not trigger another round.
  observer.observe(root, { childList: true, subtree: true, characterData: true });
  return () => {
    observer.disconnect();
    if (pending) cancelAnimationFrame(pending);
  };
}
