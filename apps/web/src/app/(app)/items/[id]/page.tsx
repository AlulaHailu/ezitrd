'use client';
// Item card and form: /items/new (create) and /items/<id> (view; edit with items.manage).
// Attributes come from the item's category and its parents ("Defined in"). Values kept from an earlier
// category are hidden by the API (D-86) and are never sent back from here, so they are not lost.
// Tax fields appear only when the tenant has turned tax on (D-42).
import { useParams, useRouter } from 'next/navigation';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { NoAccess } from '@/components/NoAccess';
import { api } from '@/lib/api';
import { flattenTree, indent, type Attribute, type Category, type CategoryDetail } from '@/lib/categories';
import { useSession } from '@/lib/session';
import { Alerts, errorText, Field, fmtDec, useAction } from '@/lib/ui';
import { DateInput } from '@/lib/dates';
import { t } from '@/lib/i18n';

interface Unit {
  id: string;
  code: string;
  name: string;
}
interface Named {
  id: string;
  name: string;
}
interface TaxRate {
  id: string;
  kind: string;
  name: string;
  ratePct: string;
  isActive: boolean;
}
type AttrValue = string | boolean | null;
interface ItemView {
  id: string;
  sku: string;
  name: string;
  description: string | null;
  category: { id: string; path: Named[] };
  baseUom: Unit;
  defaultSalePrice: string;
  taxRate: { id: string; name: string; ratePct: string } | null;
  barcode: string | null;
  isActive: boolean;
  attributes: (Attribute & { value: AttrValue })[];
  conversions: { uom: Unit; factor: string }[];
  reorder: { store: Named; minQty: string; reorderQty: string | null }[];
  groupPrices: { group: Named; price: string }[];
}

const EMPTY = {
  sku: '',
  name: '',
  description: '',
  categoryId: '',
  baseUomId: '',
  defaultSalePrice: '',
  taxRateId: '',
  barcode: '',
  isActive: true,
};

export default function ItemPage() {
  const { id } = useParams<{ id: string }>();
  const isNew = id === 'new';
  const router = useRouter();
  const { can } = useSession();
  const allowed = can('items.view');
  const manage = can('items.manage');
  const canStores = can('stores.view');
  const canGroups = can('customers.view');
  const act = useAction();
  const { setError } = act;

  const [cats, setCats] = useState<Category[]>([]);
  const [units, setUnits] = useState<Unit[]>([]);
  const [stores, setStores] = useState<Named[] | null>(null); // null = not allowed to list stores
  const [groups, setGroups] = useState<Named[] | null>(null); // null = not allowed to list groups
  const [taxEnabled, setTaxEnabled] = useState(false);
  const [rates, setRates] = useState<TaxRate[]>([]);

  const [f, setF] = useState(EMPTY);
  const [defs, setDefs] = useState<Attribute[]>([]);
  const [attrs, setAttrs] = useState<Record<string, AttrValue>>({});
  // Attributes the user changed since loading. An update sends ONLY these: values the API is hiding (D-86)
  // are unknown to this page, and sending them as empty would erase them.
  const [touched, setTouched] = useState<Set<string>>(new Set());
  const [conversions, setConversions] = useState<{ uomId: string; factor: string }[]>([]);
  const [reorder, setReorder] = useState<{ storeId: string; minQty: string; reorderQty: string }[]>([]);
  const [prices, setPrices] = useState<{ groupId: string; price: string }[]>([]);
  const [title, setTitle] = useState(t('items.doc.newItem'));
  const [loaded, setLoaded] = useState(false);

  const fill = useCallback((it: ItemView) => {
    setF({
      sku: it.sku,
      name: it.name,
      description: it.description ?? '',
      categoryId: it.category.id,
      baseUomId: it.baseUom.id,
      defaultSalePrice: it.defaultSalePrice,
      taxRateId: it.taxRate?.id ?? '',
      barcode: it.barcode ?? '',
      isActive: it.isActive,
    });
    setDefs(it.attributes);
    setAttrs(Object.fromEntries(it.attributes.map((a) => [a.id, a.value])));
    setTouched(new Set());
    setConversions(it.conversions.map((c) => ({ uomId: c.uom.id, factor: c.factor })));
    setReorder(
      it.reorder.map((r) => ({ storeId: r.store.id, minQty: r.minQty, reorderQty: r.reorderQty ?? '' })),
    );
    setPrices(it.groupPrices.map((g) => ({ groupId: g.group.id, price: g.price })));
    setTitle(it.name);
  }, []);

  useEffect(() => {
    if (!allowed) return;
    (async () => {
      const [c, u, t] = await Promise.all([
        api<{ categories: Category[] }>('/api/categories'),
        api<{ units: Unit[] }>('/api/units'),
        api<{ taxEnabled: boolean; rates: TaxRate[] }>('/api/tax-rates'),
      ]);
      setCats(c.categories);
      setUnits(u.units);
      setTaxEnabled(t.taxEnabled);
      setRates(t.rates);
      if (canStores) setStores((await api<{ stores: Named[] }>('/api/stores?limit=500')).stores);
      if (canGroups) setGroups((await api<{ groups: Named[] }>('/api/customer-groups')).groups);
      if (isNew) {
        const want = new URLSearchParams(window.location.search).get('categoryId');
        const start = c.categories.find((x) => x.id === want) ?? null;
        setF((x) => ({ ...x, categoryId: start?.id ?? '', baseUomId: u.units[0]?.id ?? '' }));
        if (start) setDefs((await api<CategoryDetail>(`/api/categories/${start.id}`)).attributes);
      } else fill((await api<{ item: ItemView }>(`/api/items/${id}`)).item);
      setLoaded(true);
    })().catch((e) => setError(errorText(e)));
  }, [allowed, canStores, canGroups, id, isNew, fill, setError]);

  if (!allowed) return <NoAccess />;

  async function changeCategory(categoryId: string) {
    setF((x) => ({ ...x, categoryId }));
    if (!categoryId) return setDefs([]);
    try {
      // Values typed for attributes the new category also has (shared parents) are kept.
      setDefs((await api<CategoryDetail>(`/api/categories/${categoryId}`)).attributes);
    } catch (e) {
      setError(errorText(e));
    }
  }

  function body() {
    const attributes: Record<string, AttrValue> = {};
    for (const d of defs) {
      const v = attrs[d.id] ?? null;
      const clean = typeof v === 'string' && v.trim() === '' ? null : v;
      if (isNew && clean === null) continue; // create: only the values that are set
      if (!isNew && !touched.has(d.id)) continue; // update: only what the user changed
      attributes[d.id] = clean; // update: null removes the value
    }
    return {
      sku: f.sku,
      name: f.name,
      description: f.description,
      categoryId: f.categoryId,
      baseUomId: f.baseUomId,
      defaultSalePrice: f.defaultSalePrice.trim() === '' ? undefined : f.defaultSalePrice.trim(),
      taxRateId: taxEnabled ? f.taxRateId || null : undefined,
      barcode: f.barcode,
      isActive: f.isActive,
      attributes,
      conversions,
      // Lists the user may not see are left out, so the server keeps them as they are.
      reorder:
        stores === null
          ? undefined
          : reorder.map((r) => ({
              storeId: r.storeId,
              minQty: r.minQty,
              reorderQty: r.reorderQty.trim() || null,
            })),
      groupPrices: groups === null ? undefined : prices,
    };
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    if (isNew) {
      let newId = '';
      const ok = await act.run(async () => {
        newId = (await api<{ item: { id: string } }>('/api/items', { method: 'POST', body: body() })).item.id;
      });
      if (ok) router.replace(`/items/${newId}`);
    } else {
      await act.run(async () => {
        fill((await api<{ item: ItemView }>(`/api/items/${id}`, { method: 'PATCH', body: body() })).item);
      }, t('items.doc.saved'));
    }
  }

  const set = <K extends keyof typeof EMPTY>(k: K, v: (typeof EMPTY)[K]) => setF((x) => ({ ...x, [k]: v }));
  const tree = flattenTree(cats);
  const usableRates = rates.filter((r) => r.isActive || r.id === f.taxRateId);

  return (
    <>
      <div className="crumbs">
        <a href="/items">{t('common.items2')}</a> › {title}
      </div>
      <h1>{title}</h1>
      <Alerts error={act.error} notice={act.notice} />
      {!loaded ? (
        <div className="muted">{t('common.loading')}</div>
      ) : (
        <form onSubmit={save}>
          <fieldset className="stack" disabled={!manage || act.busy}>
            <div className="card stack">
              <h2 className="h">{t('common.item')}</h2>
              <div className="row">
                <Field label={t('items.doc.sku')} grow={false} width={160}>
                  <input className="in" required value={f.sku} onChange={(e) => set('sku', e.target.value)} />
                </Field>
                <Field label={t('common.name')}>
                  <input
                    className="in"
                    required
                    value={f.name}
                    onChange={(e) => set('name', e.target.value)}
                  />
                </Field>
              </div>
              <div className="row">
                <Field label={t('items.doc.category')}>
                  <select
                    className="in"
                    required
                    value={f.categoryId}
                    onChange={(e) => void changeCategory(e.target.value)}
                  >
                    <option value="">{t('items.doc.choose')}</option>
                    {tree.map(({ cat, depth }) => (
                      <option key={cat.id} value={cat.id} disabled={!cat.isActive && cat.id !== f.categoryId}>
                        {indent(cat.name, depth)}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label={t('items.doc.baseUnit')} grow={false} width={140}>
                  <select
                    className="in"
                    required
                    value={f.baseUomId}
                    onChange={(e) => set('baseUomId', e.target.value)}
                  >
                    {units.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.code} – {u.name}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label={t('items.doc.defaultSalePriceEtb')} grow={false} width={180}>
                  <input
                    className="in"
                    inputMode="decimal"
                    placeholder="0.00"
                    value={f.defaultSalePrice}
                    onChange={(e) => set('defaultSalePrice', e.target.value)}
                  />
                </Field>
                {taxEnabled && (
                  <Field label={t('items.doc.taxRate')} grow={false} width={180}>
                    <select
                      className="in"
                      value={f.taxRateId}
                      onChange={(e) => set('taxRateId', e.target.value)}
                    >
                      <option value="">{t('items.doc.none')}</option>
                      {usableRates.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name} ({fmtDec(r.ratePct)}%)
                        </option>
                      ))}
                    </select>
                  </Field>
                )}
              </div>
              <div className="row">
                <Field label={t('items.doc.barcode')} grow={false} width={220}>
                  <input className="in" value={f.barcode} onChange={(e) => set('barcode', e.target.value)} />
                </Field>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={f.isActive}
                    onChange={(e) => set('isActive', e.target.checked)}
                  />
                  {t('common.active')}
                </label>
              </div>
              <Field label={t('items.doc.description')}>
                <textarea
                  className="in"
                  value={f.description}
                  onChange={(e) => set('description', e.target.value)}
                />
              </Field>
              {units.length === 0 && (
                <p className="muted" style={{ margin: 0 }}>
                  {t('items.doc.noUnitsYetAddUnits')} <a href="/stores">{t('common.storesAndUnits')}</a>{' '}
                  {t('items.doc.page')}
                </p>
              )}
            </div>

            <AttributesCard
              defs={defs}
              attrs={attrs}
              onChange={(id, v) => {
                setAttrs((a) => ({ ...a, [id]: v }));
                setTouched((t) => new Set(t).add(id));
              }}
            />

            <div className="card stack">
              <h2 className="h">{t('items.doc.otherUnits')}</h2>
              <p className="muted" style={{ margin: 0 }}>
                {t('items.doc.forExample1Box12')}
              </p>
              {conversions.map((c, i) => (
                <div className="row" key={i}>
                  <Field label={t('items.doc.unit')} grow={false} width={180}>
                    <select
                      className="in"
                      value={c.uomId}
                      onChange={(e) =>
                        setConversions(
                          conversions.map((x, j) => (j === i ? { ...x, uomId: e.target.value } : x)),
                        )
                      }
                    >
                      {units
                        .filter((u) => u.id !== f.baseUomId)
                        .map((u) => (
                          <option key={u.id} value={u.id}>
                            {u.code}
                          </option>
                        ))}
                    </select>
                  </Field>
                  <Field label={t('items.doc.baseUnitsInOne')} grow={false} width={160}>
                    <input
                      className="in"
                      inputMode="decimal"
                      required
                      value={c.factor}
                      onChange={(e) =>
                        setConversions(
                          conversions.map((x, j) => (j === i ? { ...x, factor: e.target.value } : x)),
                        )
                      }
                    />
                  </Field>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => setConversions(conversions.filter((_, j) => j !== i))}
                  >
                    {t('common.remove')}
                  </button>
                </div>
              ))}
              <div>
                <button
                  type="button"
                  className="btn small"
                  disabled={units.filter((u) => u.id !== f.baseUomId).length === 0}
                  onClick={() =>
                    setConversions([
                      ...conversions,
                      { uomId: units.find((u) => u.id !== f.baseUomId)?.id ?? '', factor: '' },
                    ])
                  }
                >
                  {t('items.doc.addUnit')}
                </button>
              </div>
            </div>

            {stores !== null && (
              <div className="card stack">
                <h2 className="h">{t('items.doc.reorderLevelPerStore')}</h2>
                <p className="muted" style={{ margin: 0 }}>
                  {t('items.doc.theDashboardWarnsWhenStock')}
                </p>
                {reorder.map((r, i) => (
                  <div className="row" key={i}>
                    <Field label={t('common.store')}>
                      <select
                        className="in"
                        value={r.storeId}
                        onChange={(e) =>
                          setReorder(reorder.map((x, j) => (j === i ? { ...x, storeId: e.target.value } : x)))
                        }
                      >
                        {stores.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field label={t('items.doc.minimum')} grow={false} width={130}>
                      <input
                        className="in"
                        inputMode="decimal"
                        required
                        value={r.minQty}
                        onChange={(e) =>
                          setReorder(reorder.map((x, j) => (j === i ? { ...x, minQty: e.target.value } : x)))
                        }
                      />
                    </Field>
                    <Field label={t('items.doc.reorderQuantity')} grow={false} width={150}>
                      <input
                        className="in"
                        inputMode="decimal"
                        value={r.reorderQty}
                        onChange={(e) =>
                          setReorder(
                            reorder.map((x, j) => (j === i ? { ...x, reorderQty: e.target.value } : x)),
                          )
                        }
                      />
                    </Field>
                    <button
                      type="button"
                      className="btn"
                      onClick={() => setReorder(reorder.filter((_, j) => j !== i))}
                    >
                      {t('common.remove')}
                    </button>
                  </div>
                ))}
                <div>
                  <button
                    type="button"
                    className="btn small"
                    disabled={stores.length === 0}
                    onClick={() =>
                      setReorder([
                        ...reorder,
                        {
                          storeId:
                            stores.find((s) => !reorder.some((r) => r.storeId === s.id))?.id ?? stores[0]!.id,
                          minQty: '',
                          reorderQty: '',
                        },
                      ])
                    }
                  >
                    {t('items.doc.addStore')}
                  </button>
                </div>
              </div>
            )}

            {groups !== null && (
              <div className="card stack">
                <h2 className="h">{t('items.doc.pricesForCustomerGroups')}</h2>
                <p className="muted" style={{ margin: 0 }}>
                  {t('items.doc.aFixedPriceForA')}
                </p>
                {prices.map((p, i) => (
                  <div className="row" key={i}>
                    <Field label={t('items.doc.group')}>
                      <select
                        className="in"
                        value={p.groupId}
                        onChange={(e) =>
                          setPrices(prices.map((x, j) => (j === i ? { ...x, groupId: e.target.value } : x)))
                        }
                      >
                        {groups.map((g) => (
                          <option key={g.id} value={g.id}>
                            {g.name}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field label={t('common.priceEtb')} grow={false} width={160}>
                      <input
                        className="in"
                        inputMode="decimal"
                        required
                        value={p.price}
                        onChange={(e) =>
                          setPrices(prices.map((x, j) => (j === i ? { ...x, price: e.target.value } : x)))
                        }
                      />
                    </Field>
                    <button
                      type="button"
                      className="btn"
                      onClick={() => setPrices(prices.filter((_, j) => j !== i))}
                    >
                      {t('common.remove')}
                    </button>
                  </div>
                ))}
                <div>
                  <button
                    type="button"
                    className="btn small"
                    disabled={groups.length === 0}
                    onClick={() =>
                      setPrices([
                        ...prices,
                        {
                          groupId:
                            groups.find((g) => !prices.some((p) => p.groupId === g.id))?.id ?? groups[0]!.id,
                          price: '',
                        },
                      ])
                    }
                  >
                    {t('items.doc.addGroupPrice')}
                  </button>
                </div>
              </div>
            )}

            {manage && (
              <div className="row">
                <button className="btn primary">
                  {isNew ? t('items.doc.createItem') : t('common.save')}
                </button>
                <a className="btn" href="/items">
                  {t('common.cancel')}
                </a>
              </div>
            )}
          </fieldset>
        </form>
      )}
    </>
  );
}

function AttributesCard({
  defs,
  attrs,
  onChange,
}: {
  defs: Attribute[];
  attrs: Record<string, AttrValue>;
  onChange(id: string, v: AttrValue): void;
}) {
  const set = onChange;
  return (
    <div className="card stack">
      <h2 className="h">{t('items.doc.attributes')}</h2>
      {defs.length === 0 ? (
        <p className="muted" style={{ margin: 0 }}>
          {t('items.doc.theChosenCategoryHasNo')}
        </p>
      ) : (
        <div className="tbl-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>{t('items.doc.attribute')}</th>
                <th>{t('items.doc.value')}</th>
                <th>{t('items.doc.definedIn')}</th>
              </tr>
            </thead>
            <tbody>
              {defs.map((d) => {
                const v = attrs[d.id] ?? null;
                const text = typeof v === 'string' ? v : '';
                return (
                  <tr key={d.id}>
                    <td>
                      {d.name}
                      {d.isRequired && <span aria-label={t('items.doc.required')}> *</span>}
                    </td>
                    <td style={{ minWidth: 220 }}>
                      {d.dataType === 'boolean' ? (
                        <select
                          className="in sm"
                          aria-label={d.name}
                          value={v === true ? 'yes' : v === false ? 'no' : ''}
                          onChange={(e) => set(d.id, e.target.value === '' ? null : e.target.value === 'yes')}
                        >
                          <option value="">—</option>
                          <option value="yes">{t('common.yes')}</option>
                          <option value="no">{t('common.no')}</option>
                        </select>
                      ) : d.dataType === 'select' ? (
                        <select
                          className="in sm"
                          aria-label={d.name}
                          value={text}
                          onChange={(e) => set(d.id, e.target.value)}
                        >
                          <option value="">—</option>
                          {(d.options ?? []).map((o) => (
                            <option key={o} value={o}>
                              {o}
                            </option>
                          ))}
                        </select>
                      ) : d.dataType === 'date' ? (
                        <DateInput small label={d.name} value={text} onChange={(v) => set(d.id, v)} />
                      ) : (
                        <input
                          className="in sm"
                          aria-label={d.name}
                          type="text"
                          inputMode={d.dataType === 'number' ? 'decimal' : undefined}
                          value={text}
                          onChange={(e) => set(d.id, e.target.value)}
                        />
                      )}
                    </td>
                    <td className="muted">{d.definedIn.name}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
