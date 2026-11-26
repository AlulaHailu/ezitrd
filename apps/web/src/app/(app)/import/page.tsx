'use client';
// CSV import for items, vendors and customers. Step 1 "Check file" is a dry run: every row is checked and
// nothing is written. Step 2 "Import" writes ALL rows or NONE (if any row fails, nothing is saved).
// Import only creates new rows; an existing SKU is an error.
import { IMPORT_COLUMNS, IMPORT_MAX_ROWS, type ImportKind } from '@ezitrd/shared';
import { useState } from 'react';
import { NoAccess } from '@/components/NoAccess';
import { api, ApiError } from '@/lib/api';
import { useSession } from '@/lib/session';
import { Alerts, Field, useAction } from '@/lib/ui';
import { useConfirm } from '@/lib/confirm';

interface Result {
  dryRun: boolean;
  rowCount: number;
  valid: boolean;
  imported: number;
  errors: { line: number; messages: string[] }[];
}

const KINDS: { kind: ImportKind; label: string; permission: string }[] = [
  { kind: 'items', label: 'Items', permission: 'items.manage' },
  { kind: 'vendors', label: 'Vendors', permission: 'vendors.manage' },
  { kind: 'customers', label: 'Customers', permission: 'customers.manage' },
];
const MAX_BYTES = 2_000_000; // the API refuses larger files

export default function ImportPage() {
  const ask = useConfirm();
  const { can } = useSession();
  const kinds = KINDS.filter((k) => can(k.permission));
  const act = useAction();
  const [kind, setKind] = useState<ImportKind | null>(null);
  const [fileName, setFileName] = useState('');
  const [csv, setCsv] = useState('');
  const [result, setResult] = useState<Result | null>(null);

  if (kinds.length === 0) return <NoAccess />;
  const current = kind ?? kinds[0]!.kind;
  const cols = IMPORT_COLUMNS[current];

  function reset() {
    setResult(null);
    act.setError('');
    act.setNotice('');
  }

  async function pickFile(file: File | undefined) {
    reset();
    setCsv('');
    setFileName(file?.name ?? '');
    if (!file) return;
    if (file.size > MAX_BYTES)
      return act.setError('The file is larger than 2 MB. Split it into smaller files.');
    setCsv(await file.text());
  }

  const send = (dryRun: boolean) =>
    api<Result>(`/api/import/${current}`, { method: 'POST', body: { csv, dryRun } });

  async function check() {
    reset();
    await act.run(async () => setResult(await send(true)));
  }

  async function runImport() {
    if (!result) return;
    if (
      !(await ask({
        title: `Import ${result.rowCount} ${current}?`,
        message: 'This cannot be undone in one step.',
        confirmLabel: 'Yes, import',
      }))
    )
      return;
    await act.run(async () => {
      try {
        const r = await send(false);
        setResult(r);
        act.setNotice(`${r.imported} ${current} imported.`);
      } catch (e) {
        // 422: some rows failed and nothing was saved (data changed since the check). Show the rows again.
        if (e instanceof ApiError && e.status === 422) {
          setResult(await send(true));
          throw new ApiError(
            422,
            'IMPORT_FAILED',
            'Nothing was imported: some rows have errors. Fix them and check again.',
          );
        }
        throw e;
      }
    });
  }

  function downloadTemplate() {
    const header = [...cols.required, ...cols.optional].join(',') + '\r\n';
    const url = URL.createObjectURL(new Blob([header], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `ezitrd-${current}-template.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <>
      <h1>Import from CSV</h1>
      <Alerts error={act.error} notice={act.notice} />

      <div className="card stack">
        <div className="row">
          <Field label="What to import" grow={false} width={180}>
            <select
              className="in"
              value={current}
              onChange={(e) => {
                setKind(e.target.value as ImportKind);
                reset();
              }}
            >
              {kinds.map((k) => (
                <option key={k.kind} value={k.kind}>
                  {k.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="CSV file (UTF-8, first row = column names)">
            <input
              className="in"
              type="file"
              accept=".csv,text/csv"
              style={{ paddingTop: 8 }}
              onChange={(e) => void pickFile(e.target.files?.[0])}
            />
          </Field>
          <button type="button" className="btn" onClick={downloadTemplate}>
            Download template
          </button>
        </div>
        <div className="muted">
          <div>
            Required columns: <strong>{cols.required.join(', ')}</strong>
          </div>
          <div>Optional columns: {cols.optional.join(', ')}</div>
          {current === 'items' && (
            <div>
              Attributes: add a column named <code>attr:</code> plus the attribute name, for example{' '}
              <code>attr:Brand</code>. <code>category</code> is the full path (
              <code>Electronics &gt; Mobile &gt; Screen</code>) or a name used only once. Categories, units
              and groups must already exist in EziTrd.
            </div>
          )}
          <div>Write numbers without thousands separators: 2100.50, not 2,100.50.</div>
          <div>At most {IMPORT_MAX_ROWS} rows per file. Every row is checked before anything is saved.</div>
        </div>
        <div className="row">
          <button className="btn primary" disabled={!csv || act.busy} onClick={() => void check()}>
            Check file
          </button>
          {result?.dryRun && result.valid && (
            <button className="btn primary" disabled={act.busy} onClick={() => void runImport()}>
              Import {result.rowCount} rows
            </button>
          )}
          {fileName && <span className="muted">{fileName}</span>}
        </div>
      </div>

      {result && (
        <div className="card stack">
          {result.valid ? (
            <p style={{ margin: 0 }}>
              {result.dryRun
                ? `All ${result.rowCount} rows are valid. Nothing has been saved yet: press "Import ${result.rowCount} rows".`
                : `Done: ${result.imported} rows imported.`}
            </p>
          ) : (
            <>
              <p style={{ margin: 0 }}>
                {result.errors.length} of {result.rowCount} rows have errors. Nothing was saved. Fix these
                lines in the file and check again.
              </p>
              <div className="tbl-wrap">
                <table className="tbl">
                  <thead>
                    <tr>
                      <th className="num">Line</th>
                      <th>Problem</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.errors.map((e) => (
                      <tr key={e.line}>
                        <td className="num">{e.line}</td>
                        <td>{e.messages.join('; ')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}
    </>
  );
}
