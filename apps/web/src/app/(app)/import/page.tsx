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
import { t } from '@/lib/i18n';

interface Result {
  dryRun: boolean;
  rowCount: number;
  valid: boolean;
  imported: number;
  errors: { line: number; messages: string[] }[];
}

const KINDS = (): { kind: ImportKind; label: string; permission: string }[] => [
  { kind: 'items', label: t('common.items2'), permission: 'items.manage' },
  { kind: 'vendors', label: t('common.vendors'), permission: 'vendors.manage' },
  { kind: 'customers', label: t('common.customers'), permission: 'customers.manage' },
];
/** "Import 12 items?" / "12 items imported." One full sentence per kind, so each language can order its words. */
function kindText(kind: ImportKind, what: 'ask' | 'done', n: number): string {
  if (kind === 'items')
    return what === 'ask' ? t('import.list.askItems', { n }) : t('import.list.doneItems', { n });
  if (kind === 'vendors')
    return what === 'ask' ? t('import.list.askVendors', { n }) : t('import.list.doneVendors', { n });
  return what === 'ask' ? t('import.list.askCustomers', { n }) : t('import.list.doneCustomers', { n });
}
const MAX_BYTES = 2_000_000; // the API refuses larger files

export default function ImportPage() {
  const ask = useConfirm();
  const { can } = useSession();
  const kinds = KINDS().filter((k) => can(k.permission));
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
    if (file.size > MAX_BYTES) return act.setError(t('import.list.theFileIsLargerThan'));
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
        title: kindText(current, 'ask', result.rowCount),
        message: t('import.list.thisCannotBeUndoneIn'),
        confirmLabel: t('import.list.yesImport'),
      }))
    )
      return;
    await act.run(async () => {
      try {
        const r = await send(false);
        setResult(r);
        act.setNotice(kindText(current, 'done', r.imported));
      } catch (e) {
        // 422: some rows failed and nothing was saved (data changed since the check). Show the rows again.
        if (e instanceof ApiError && e.status === 422) {
          setResult(await send(true));
          throw new ApiError(422, 'IMPORT_FAILED', t('import.list.nothingWasImportedSomeRows'));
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
      <h1>{t('import.list.importFromCsv')}</h1>
      <Alerts error={act.error} notice={act.notice} />

      <div className="card stack">
        <div className="row">
          <Field label={t('import.list.whatToImport')} grow={false} width={180}>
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
          <Field label={t('import.list.csvFileUtf8First')}>
            <input
              className="in"
              type="file"
              accept=".csv,text/csv"
              style={{ paddingTop: 8 }}
              onChange={(e) => void pickFile(e.target.files?.[0])}
            />
          </Field>
          <button type="button" className="btn" onClick={downloadTemplate}>
            {t('import.list.downloadTemplate')}
          </button>
        </div>
        <div className="muted">
          <div>
            {t('import.list.requiredColumns')} <strong>{cols.required.join(', ')}</strong>
          </div>
          <div>{t('import.list.optionalColumns', { v: cols.optional.join(', ') })}</div>
          {current === 'items' && (
            <div>
              {t('import.list.attributesAddAColumnNamed')} <code>attr:</code>{' '}
              {t('import.list.plusTheAttributeNameFor')} <code>attr:Brand</code>. <code>category</code>{' '}
              {t('import.list.isTheFullPath')}
              <code>{t('import.list.electronicsGtMobileGtScreen')}</code>
              {t('import.list.orANameUsedOnly')}
            </div>
          )}
          <div>{t('import.list.writeNumbersWithoutThousandsSeparators')}</div>
          <div>{t('import.list.atMostRowsPerFile', { IMPORT_MAX_ROWS })}</div>
        </div>
        <div className="row">
          <button className="btn primary" disabled={!csv || act.busy} onClick={() => void check()}>
            {t('import.list.checkFile')}
          </button>
          {result?.dryRun && result.valid && (
            <button className="btn primary" disabled={act.busy} onClick={() => void runImport()}>
              {t('import.list.importRows', { rowCount: result.rowCount })}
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
                ? t('import.list.allRowsAreValidNothing', {
                    rowCount: result.rowCount,
                    rowCount2: result.rowCount,
                  })
                : t('import.list.doneRowsImported', { imported: result.imported })}
            </p>
          ) : (
            <>
              <p style={{ margin: 0 }}>
                {t('import.list.ofRowsHaveErrorsNothing', {
                  v: result.errors.length,
                  rowCount: result.rowCount,
                })}
              </p>
              <div className="tbl-wrap">
                <table className="tbl">
                  <thead>
                    <tr>
                      <th className="num">{t('import.list.line')}</th>
                      <th>{t('import.list.problem')}</th>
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
