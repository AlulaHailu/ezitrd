// D-142: the pieces of the data export that need no database (ZIP writer, CSV cells).
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { csvCell, toCsv } from './export';
import { unzipFiles, zipFiles } from './zip';

describe('zipFiles', () => {
  it('round-trips names (UTF-8), empty and large files', () => {
    const big = Buffer.from('ሰላም, '.repeat(50_000));
    const zip = zipFiles([
      { name: 'README.txt', data: Buffer.from('hello\n') },
      { name: 'data/empty.csv', data: Buffer.alloc(0) },
      { name: 'data/ሰላም.csv', data: big },
    ]);
    expect(zip.length).toBeLessThan(big.length / 10); // deflate really compresses
    const back = unzipFiles(zip);
    expect(back.map((e) => e.name)).toEqual(['README.txt', 'data/empty.csv', 'data/ሰላም.csv']);
    expect(back[0]!.data.toString()).toBe('hello\n');
    expect(back[1]!.data.length).toBe(0);
    expect(back[2]!.data.equals(big)).toBe(true);
  });

  it('is a file other tools can open (python zipfile, when available)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ezitrd-zip-'));
    try {
      const file = join(dir, 'a.zip');
      writeFileSync(file, zipFiles([{ name: 'x/y.csv', data: Buffer.from('a,b\n1,2\n') }]));
      const python = process.platform === 'win32' ? 'python' : 'python3';
      try {
        execFileSync(python, ['-I', '-c', 'pass']);
      } catch {
        return; // no Python on this machine: the round trip above still covers the format
      }
      const out = execFileSync(
        python,
        [
          '-I',
          '-c',
          'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; print(z.read("x/y.csv").decode())',
          file,
        ],
        { encoding: 'utf8' },
      );
      expect(out.replace(/\r/g, '')).toBe('a,b\n1,2\n\n');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('csvCell', () => {
  it('writes plain values as they are and empty for null', () => {
    expect(csvCell('Kebede Hardware')).toBe('Kebede Hardware');
    expect(csvCell(null)).toBe('');
    expect(csvCell(undefined)).toBe('');
    expect(csvCell(true)).toBe('true');
    expect(csvCell('1420.0000')).toBe('1420.0000');
    expect(csvCell('-12.500')).toBe('-12.500'); // a negative quantity stays a number
  });

  it('quotes commas, quotes and line breaks', () => {
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('line1\nline2')).toBe('"line1\nline2"');
  });

  it('dates as ISO text, JSON as JSON, bytes as base64', () => {
    expect(csvCell(new Date('2026-11-26T10:00:00.000Z'))).toBe('2026-11-26T10:00:00.000Z');
    expect(csvCell({ a: 1 })).toBe('"{""a"":1}"');
    expect(csvCell(['x', 'y'])).toBe('"[""x"",""y""]"');
    expect(csvCell(Buffer.from('hi'))).toBe('aGk=');
  });

  it('defuses spreadsheet formulas (text starting with = + - @ that is not a number)', () => {
    expect(csvCell('=HYPERLINK("http://x")')).toBe(`"'=HYPERLINK(""http://x"")"`);
    expect(csvCell('+251911000000')).toBe('+251911000000'); // a phone number is a number, kept as typed
    expect(csvCell('+cmd|x')).toBe("'+cmd|x");
    expect(csvCell('-cmd')).toBe("'-cmd");
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
  });
});

describe('toCsv', () => {
  it('starts with a UTF-8 BOM (Excel shows Amharic correctly), header, CRLF rows', () => {
    const csv = toCsv(
      ['name', 'qty'],
      [
        { name: 'ሳሙና', qty: '3.000' },
        { name: 'a,b', qty: null },
      ],
    );
    expect(csv.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))).toBe(true);
    expect(csv.subarray(3).toString('utf8')).toBe('name,qty\r\nሳሙና,3.000\r\n"a,b",\r\n');
  });
});
