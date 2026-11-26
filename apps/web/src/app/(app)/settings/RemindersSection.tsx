'use client';
// Settings -> Reminders (reminders.manage, Phase 5): per reminder, on/off, shown in the app, included in the daily
// email digest (D-138), and for due-date reminders how many days before the due date they start. SMS comes in
// release 1.1 (D-50). Turning a reminder off clears its open reminders at once.
import { useEffect, useState, type FormEvent } from 'react';
import { api } from '@/lib/api';
import { Alerts, errorText, useAction } from '@/lib/ui';

interface Rule {
  kind: string;
  isActive: boolean;
  inApp: boolean;
  email: boolean;
  daysBeforeDue?: number;
}

const LABELS: Record<string, { name: string; help: string }> = {
  cash_collection: { name: 'Cash to collect', help: 'Customer invoices due soon or overdue' },
  payable_due: { name: 'Payments due to vendors', help: 'Purchases to pay soon or overdue' },
  min_stock: { name: 'Low stock', help: 'Items at or below the minimum set for a store' },
  out_of_stock: { name: 'Out of stock', help: 'Nothing left of an item in a store' },
  po_overdue: { name: 'Deliveries overdue', help: 'Sent orders past their expected delivery date' },
};

export function RemindersSection() {
  const act = useAction();
  const { setError } = act;
  const [rules, setRules] = useState<Rule[] | null>(null);

  useEffect(() => {
    api<{ rules: Rule[] }>('/api/settings/reminders')
      .then((r) => setRules(r.rules))
      .catch((e) => setError(errorText(e)));
  }, [setError]);

  const change = (kind: string, patch: Partial<Rule>) =>
    setRules((rs) => rs?.map((r) => (r.kind === kind ? { ...r, ...patch } : r)) ?? null);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!rules) return;
    await act.run(async () => {
      const r = await api<{ rules: Rule[] }>('/api/settings/reminders', { method: 'PATCH', body: { rules } });
      setRules(r.rules);
    }, 'Reminder settings saved.');
  }

  return (
    <form className="card stack" onSubmit={save}>
      <h2 className="h">Reminders</h2>
      <Alerts error={act.error} notice={act.notice} />
      <p className="muted" style={{ margin: 0 }}>
        The daily email goes to each user once a day from 07:00 with the reminders their role may see. SMS
        reminders are coming in release 1.1.
      </p>
      {rules && (
        <div className="tbl-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>Reminder</th>
                <th>On</th>
                <th>In the app</th>
                <th>Daily email</th>
                <th>Start before due date</th>
              </tr>
            </thead>
            <tbody>
              {rules.map((r) => {
                const l = LABELS[r.kind] ?? { name: r.kind, help: '' };
                return (
                  <tr key={r.kind} className={r.isActive ? '' : 'dim'}>
                    <td>
                      {l.name}
                      <div className="muted small">{l.help}</div>
                    </td>
                    <td>
                      <input
                        type="checkbox"
                        aria-label={`${l.name}: on`}
                        checked={r.isActive}
                        onChange={(e) => change(r.kind, { isActive: e.target.checked })}
                      />
                    </td>
                    <td>
                      <input
                        type="checkbox"
                        aria-label={`${l.name}: in the app`}
                        checked={r.inApp}
                        disabled={!r.isActive}
                        onChange={(e) => change(r.kind, { inApp: e.target.checked })}
                      />
                    </td>
                    <td>
                      <input
                        type="checkbox"
                        aria-label={`${l.name}: daily email`}
                        checked={r.email}
                        disabled={!r.isActive}
                        onChange={(e) => change(r.kind, { email: e.target.checked })}
                      />
                    </td>
                    <td>
                      {r.daysBeforeDue !== undefined ? (
                        <span className="row" style={{ alignItems: 'center', gap: 6 }}>
                          <input
                            className="in sm"
                            style={{ width: 70 }}
                            type="number"
                            min={0}
                            max={60}
                            aria-label={`${l.name}: days before due date`}
                            value={r.daysBeforeDue}
                            disabled={!r.isActive}
                            onChange={(e) =>
                              change(r.kind, {
                                daysBeforeDue: Math.max(0, Math.min(60, parseInt(e.target.value || '0', 10))),
                              })
                            }
                          />
                          days
                        </span>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <div>
        <button className="btn primary" disabled={act.busy || !rules}>
          Save
        </button>
      </div>
    </form>
  );
}
