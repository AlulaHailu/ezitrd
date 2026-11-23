// Minimal CSV reader for imports (RFC 4180: commas, double quotes, "" inside quotes, CRLF or LF).
// Deliberately small and boring; no dependency. Headers are lower-cased and trimmed; cells are trimmed.

export interface CsvRow {
  /** 1-based line number in the file where the row starts (the header is line 1). */
  line: number;
  cells: Record<string, string>;
}

export interface CsvTable {
  headers: string[];
  rows: CsvRow[];
}

export class CsvError extends Error {}

function splitRecords(text: string): { line: number; cells: string[] }[] {
  const out: { line: number; cells: string[] }[] = [];
  let cells: string[] = [];
  let cell = '';
  let inQuotes = false;
  let line = 1;
  let recordLine = 1;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else inQuotes = false;
      } else {
        if (ch === '\n') line++;
        cell += ch;
      }
      continue;
    }
    if (ch === '"') inQuotes = true;
    else if (ch === ',') {
      cells.push(cell);
      cell = '';
    } else if (ch === '\r') {
      // ignored; \n ends the record
    } else if (ch === '\n') {
      cells.push(cell);
      out.push({ line: recordLine, cells });
      cells = [];
      cell = '';
      line++;
      recordLine = line;
    } else cell += ch;
  }
  if (inQuotes) throw new CsvError(`Unclosed quote starting on line ${recordLine}`);
  cells.push(cell);
  out.push({ line: recordLine, cells });
  // Blank lines (a single empty cell) are skipped.
  return out.filter((r) => !(r.cells.length === 1 && r.cells[0]!.trim() === ''));
}

export function parseCsv(input: string): CsvTable {
  const text = input.startsWith('﻿') ? input.slice(1) : input;
  const records = splitRecords(text);
  if (records.length === 0) throw new CsvError('The file is empty');
  const headers = records[0]!.cells.map((h) => h.trim().toLowerCase());
  const seen = new Set<string>();
  for (const h of headers) {
    if (h === '') throw new CsvError('The header row has an empty column name');
    if (seen.has(h)) throw new CsvError(`Duplicate column "${h}" in the header row`);
    seen.add(h);
  }
  const rows: CsvRow[] = records.slice(1).map((r) => {
    if (r.cells.length > headers.length)
      throw new CsvError(
        `line ${r.line} has ${r.cells.length} cells but the header has ${headers.length} columns`,
      );
    const cells: Record<string, string> = {};
    headers.forEach((h, i) => (cells[h] = (r.cells[i] ?? '').trim()));
    return { line: r.line, cells };
  });
  return { headers, rows };
}
