'use client';
// Items and categories (items.view; editing categories needs categories.manage, items needs items.manage).
// Layout from docs/mockups-source/Items.dc.html: category tree on the left, items of the selected category
// (and its sub-categories) on the right, then the category's attributes with the "Defined in" column.
// Stock on hand and batches are Phase 3.
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { NoAccess } from '@/components/NoAccess';
import { api } from '@/lib/api';
import {
  flattenTree,
  indent,
  subtree,
  type Attribute,
  type Category,
  type CategoryDetail,
} from '@/lib/categories';
import { useSession } from '@/lib/session';
import { Alerts, errorText, Field, fmtMoney, useAction } from '@/lib/ui';
import { useConfirm } from '@/lib/confirm';

interface ItemRow {
  id: string;
  sku: string;
  name: string;
  category: { id: string; name: string };
  baseUomCode: string;
  defaultSalePrice: string;
  isActive: boolean;
}

const PAGE = 100;
const TYPES = ['text', 'number', 'select', 'boolean', 'date'] as const;
const TYPE_LABEL: Record<Attribute['dataType'], string> = {
  text: 'Text',
  number: 'Number',
  select: 'List',
  boolean: 'Yes / no',
  date: 'Date',
};

export default function ItemsPage() {
  const { can } = useSession();
  const allowed = can('items.view');
  const manageCats = can('categories.manage');
  const manageItems = can('items.manage');
  const act = useAction();
  const { setError } = act;

  const [cats, setCats] = useState<Category[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<CategoryDetail | null>(null);
  const [items, setItems] = useState<ItemRow[]>([]);
  const [total, setTotal] = useState(0);
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const [inactive, setInactive] = useState(false);
  const [offset, setOffset] = useState(0);

  const loadCats = useCallback(async () => {
    setCats((await api<{ categories: Category[] }>('/api/categories')).categories);
  }, []);

  // Only the LATEST request may update the screen: a slow reply for a category the user has already left
  // must not replace the one now selected (found by the browser tests).
  const detailReq = useRef(0);
  const itemsReq = useRef(0);

  const loadDetail = useCallback(async (id: string | null) => {
    const n = ++detailReq.current;
    const d = id ? await api<CategoryDetail>(`/api/categories/${id}`) : null;
    if (n === detailReq.current) setDetail(d);
  }, []);

  const loadItems = useCallback(async () => {
    const n = ++itemsReq.current;
    const p = new URLSearchParams({ limit: String(PAGE), offset: String(offset) });
    if (search) p.set('q', search);
    if (inactive) p.set('includeInactive', 'true');
    if (selected) p.set('categoryId', selected);
    const r = await api<{ items: ItemRow[]; total: number }>(`/api/items?${p}`);
    if (n !== itemsReq.current) return;
    setItems(r.items);
    setTotal(r.total);
  }, [offset, search, inactive, selected]);

  useEffect(() => {
    if (allowed) loadCats().catch((e) => setError(errorText(e)));
  }, [allowed, loadCats, setError]);
  useEffect(() => {
    if (allowed) loadItems().catch((e) => setError(errorText(e)));
  }, [allowed, loadItems, setError]);
  useEffect(() => {
    if (allowed) loadDetail(selected).catch((e) => setError(errorText(e)));
  }, [allowed, selected, loadDetail, setError]);

  if (!allowed) return <NoAccess />;

  const tree = flattenTree(cats);
  const refresh = async () => {
    await Promise.all([loadCats(), loadDetail(selected), loadItems()]);
  };
  const pick = (id: string | null) => {
    setSelected(id);
    setOffset(0);
  };

  return (
    <>
      <div className="head">
        <h1>Items and categories</h1>
        {manageItems && cats.length > 0 && (
          <a className="btn primary" href={selected ? `/items/new?categoryId=${selected}` : '/items/new'}>
            New item
          </a>
        )}
      </div>
      <Alerts error={act.error} notice={act.notice} />

      <div className="cols">
        <aside className="card stack" style={{ padding: 12 }}>
          <h2 className="sub" style={{ padding: '4px 10px 0' }}>
            Categories
          </h2>
          <ul className="tree">
            <li>
              <button className={selected === null ? 'active' : ''} onClick={() => pick(null)}>
                <span>All items</span>
              </button>
            </li>
            {tree.map(({ cat, depth }) => (
              <li key={cat.id}>
                <button
                  className={selected === cat.id ? 'active' : ''}
                  style={{ paddingLeft: 10 + depth * 16 }}
                  onClick={() => pick(cat.id)}
                >
                  <span className={cat.isActive ? '' : 'inactive'}>{cat.name}</span>
                  <span className="muted">{cat.itemCount}</span>
                </button>
              </li>
            ))}
          </ul>
          {cats.length === 0 && (
            <p className="muted" style={{ margin: '0 10px' }}>
              No categories yet.{manageCats ? ' Add one below.' : ''}
            </p>
          )}
          {manageCats && (
            <NewCategory
              parent={detail?.category ?? null}
              onCreated={async (id) => {
                await loadCats();
                pick(id);
              }}
              run={act.run}
            />
          )}
        </aside>

        <div className="stack">
          <ItemList
            items={items}
            total={total}
            offset={offset}
            setOffset={setOffset}
            q={q}
            setQ={setQ}
            onSearch={() => {
              setSearch(q.trim());
              setOffset(0);
            }}
            inactive={inactive}
            setInactive={(v) => {
              setInactive(v);
              setOffset(0);
            }}
            title={detail ? detail.path.map((p) => p.name).join(' › ') : 'All items'}
          />
          {detail && (
            <CategoryPanel
              key={detail.category.id}
              detail={detail}
              cats={cats}
              manage={manageCats}
              run={act.run}
              onChanged={refresh}
            />
          )}
        </div>
      </div>
    </>
  );
}

type Run = (action: () => Promise<unknown>, success?: string) => Promise<boolean>;

function ItemList(p: {
  items: ItemRow[];
  total: number;
  offset: number;
  setOffset(n: number): void;
  q: string;
  setQ(s: string): void;
  onSearch(): void;
  inactive: boolean;
  setInactive(v: boolean): void;
  title: string;
}) {
  return (
    <div className="card stack">
      <div className="head">
        <h2 className="h" style={{ margin: 0 }}>
          {p.title}
        </h2>
        <span className="muted">{p.total} item(s)</span>
      </div>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          p.onSearch();
        }}
      >
        <input
          className="in grow"
          placeholder="Search by name, SKU or barcode"
          aria-label="Search items"
          value={p.q}
          onChange={(e) => p.setQ(e.target.value)}
        />
        <button className="btn">Search</button>
        <label className="check">
          <input type="checkbox" checked={p.inactive} onChange={(e) => p.setInactive(e.target.checked)} />
          Show inactive
        </label>
      </form>
      <div className="tbl-wrap">
        <table className="tbl">
          <thead>
            <tr>
              <th>SKU</th>
              <th>Name</th>
              <th>Category</th>
              <th>Unit</th>
              <th className="num">Default price (ETB)</th>
            </tr>
          </thead>
          <tbody>
            {p.items.map((it) => (
              <tr key={it.id} className={it.isActive ? '' : 'dim'}>
                <td>{it.sku}</td>
                <td>
                  <a href={`/items/${it.id}`}>{it.name}</a>
                  {!it.isActive && <span className="pill mute"> inactive</span>}
                </td>
                <td>{it.category.name}</td>
                <td>{it.baseUomCode}</td>
                <td className="num">{fmtMoney(it.defaultSalePrice)}</td>
              </tr>
            ))}
            {p.items.length === 0 && (
              <tr>
                <td colSpan={5} className="muted">
                  No items.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {p.total > PAGE && (
        <div className="row" style={{ alignItems: 'center' }}>
          <button
            className="btn small"
            disabled={p.offset === 0}
            onClick={() => p.setOffset(p.offset - PAGE)}
          >
            Previous
          </button>
          <span className="muted">
            {p.offset + 1}–{Math.min(p.offset + PAGE, p.total)} of {p.total}
          </span>
          <button
            className="btn small"
            disabled={p.offset + PAGE >= p.total}
            onClick={() => p.setOffset(p.offset + PAGE)}
          >
            Next
          </button>
        </div>
      )}
    </div>
  );
}

function NewCategory({
  parent,
  onCreated,
  run,
}: {
  parent: { id: string; name: string } | null;
  onCreated(id: string): Promise<void>;
  run: Run;
}) {
  const [name, setName] = useState('');
  const [under, setUnder] = useState(true);
  const parentId = parent && under ? parent.id : null;

  async function submit(e: FormEvent) {
    e.preventDefault();
    let id = '';
    const ok = await run(async () => {
      const r = await api<{ category: { id: string } }>('/api/categories', {
        method: 'POST',
        body: { name, parentId },
      });
      id = r.category.id;
    }, `Category "${name.trim()}" added.`);
    if (ok) {
      setName('');
      await onCreated(id);
    }
  }

  return (
    <form
      className="stack"
      style={{ gap: 8, padding: '8px 10px 4px', borderTop: '1px solid var(--line)' }}
      onSubmit={submit}
    >
      <Field label="Add category">
        <input className="in" required value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      {parent && (
        <label className="check" style={{ height: 'auto' }}>
          <input type="checkbox" checked={under} onChange={(e) => setUnder(e.target.checked)} />
          Inside “{parent.name}”
        </label>
      )}
      <button className="btn small">Add category</button>
    </form>
  );
}

function CategoryPanel({
  detail,
  cats,
  manage,
  run,
  onChanged,
}: {
  detail: CategoryDetail;
  cats: Category[];
  manage: boolean;
  run: Run;
  onChanged(): Promise<void>;
}) {
  const ask = useConfirm();
  const c = detail.category;
  const [name, setName] = useState(c.name);
  const [parentId, setParentId] = useState(c.parentId ?? '');
  const [editing, setEditing] = useState<Attribute | null>(null);
  const blocked = subtree(cats, c.id); // cannot move a category under itself
  const own = (a: Attribute) => a.definedIn.id === c.id;

  async function saveCategory(e: FormEvent) {
    e.preventDefault();
    if (
      await run(
        () => api(`/api/categories/${c.id}`, { method: 'PATCH', body: { name, parentId: parentId || null } }),
        'Category saved.',
      )
    )
      await onChanged();
  }

  async function toggleActive() {
    if (
      await run(
        () => api(`/api/categories/${c.id}`, { method: 'PATCH', body: { isActive: !c.isActive } }),
        c.isActive ? 'Category deactivated.' : 'Category reactivated.',
      )
    )
      await onChanged();
  }

  async function removeAttribute(a: Attribute) {
    if (
      !(await ask({
        title: `Delete the attribute "${a.name}"?`,
        confirmLabel: 'Delete attribute',
        cancelLabel: 'Keep it',
        danger: true,
      }))
    )
      return;
    if (
      await run(() => api(`/api/attributes/${a.id}`, { method: 'DELETE' }), `Attribute "${a.name}" deleted.`)
    )
      await onChanged();
  }

  return (
    <div className="card stack">
      <div className="head">
        <h2 className="h" style={{ margin: 0 }}>
          Category: {c.name} {!c.isActive && <span className="pill mute">inactive</span>}
        </h2>
        {manage && (
          <button className="btn small" onClick={() => void toggleActive()}>
            {c.isActive ? 'Deactivate' : 'Reactivate'}
          </button>
        )}
      </div>

      {manage && (
        <form className="row" onSubmit={saveCategory}>
          <Field label="Name">
            <input className="in" required value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Inside">
            <select className="in" value={parentId} onChange={(e) => setParentId(e.target.value)}>
              <option value="">(top level)</option>
              {flattenTree(cats).map(({ cat, depth }) => (
                <option key={cat.id} value={cat.id} disabled={blocked.has(cat.id)}>
                  {indent(cat.name, depth)}
                </option>
              ))}
            </select>
          </Field>
          <button className="btn">Save category</button>
        </form>
      )}

      <h3 className="sub">Attributes</h3>
      <p className="muted" style={{ margin: 0 }}>
        Items in this category get these attributes. Attributes of a parent category are inherited.
      </p>
      <div className="tbl-wrap">
        <table className="tbl">
          <thead>
            <tr>
              <th>Attribute</th>
              <th>Type</th>
              <th>Required</th>
              <th>Defined in</th>
              {manage && <th />}
            </tr>
          </thead>
          <tbody>
            {detail.attributes.map((a) => (
              <tr key={a.id}>
                <td>{a.name}</td>
                <td>
                  {TYPE_LABEL[a.dataType]}
                  {a.options && <span className="muted"> ({a.options.join(', ')})</span>}
                </td>
                <td>{a.isRequired ? 'Yes' : 'No'}</td>
                <td className={own(a) ? '' : 'muted'}>{a.definedIn.name}</td>
                {manage && (
                  <td style={{ whiteSpace: 'nowrap' }}>
                    {own(a) ? (
                      <>
                        <button className="btn small" onClick={() => setEditing(a)}>
                          Edit
                        </button>{' '}
                        <button className="btn small" onClick={() => void removeAttribute(a)}>
                          Delete
                        </button>
                      </>
                    ) : (
                      <span className="muted">inherited</span>
                    )}
                  </td>
                )}
              </tr>
            ))}
            {detail.attributes.length === 0 && (
              <tr>
                <td colSpan={manage ? 5 : 4} className="muted">
                  No attributes.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {manage && (
        <AttributeForm
          key={editing?.id ?? 'new'}
          categoryId={c.id}
          editing={editing}
          run={run}
          onDone={async () => {
            setEditing(null);
            await onChanged();
          }}
          onCancel={() => setEditing(null)}
        />
      )}
    </div>
  );
}

function AttributeForm({
  categoryId,
  editing,
  run,
  onDone,
  onCancel,
}: {
  categoryId: string;
  editing: Attribute | null;
  run: Run;
  onDone(): Promise<void>;
  onCancel(): void;
}) {
  const [name, setName] = useState(editing?.name ?? '');
  const [dataType, setDataType] = useState<Attribute['dataType']>(editing?.dataType ?? 'text');
  const [options, setOptions] = useState(editing?.options?.join('\n') ?? '');
  const [isRequired, setIsRequired] = useState(editing?.isRequired ?? false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const opts = options
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    const withOptions = dataType === 'select' ? { options: opts } : {};
    const ok = editing
      ? await run(
          () =>
            api(`/api/attributes/${editing.id}`, {
              method: 'PATCH',
              body: { name, isRequired, ...withOptions },
            }),
          `Attribute "${name.trim()}" saved.`,
        )
      : await run(
          () =>
            api(`/api/categories/${categoryId}/attributes`, {
              method: 'POST',
              body: { name, dataType, isRequired, ...withOptions },
            }),
          `Attribute "${name.trim()}" added.`,
        );
    if (ok) {
      if (!editing) {
        setName('');
        setOptions('');
        setIsRequired(false);
      }
      await onDone();
    }
  }

  return (
    <form className="stack" style={{ borderTop: '1px solid var(--line)', paddingTop: 16 }} onSubmit={submit}>
      <h3 className="sub">{editing ? `Edit attribute “${editing.name}”` : 'Add attribute'}</h3>
      <div className="row">
        <Field label="Name">
          <input className="in" required value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Type" grow={false} width={150}>
          {/* The type cannot change after creation: existing values would no longer fit. */}
          <select
            className="in"
            value={dataType}
            disabled={!!editing}
            onChange={(e) => setDataType(e.target.value as Attribute['dataType'])}
          >
            {TYPES.map((t) => (
              <option key={t} value={t}>
                {TYPE_LABEL[t]}
              </option>
            ))}
          </select>
        </Field>
        <label className="check">
          <input type="checkbox" checked={isRequired} onChange={(e) => setIsRequired(e.target.checked)} />
          Required
        </label>
      </div>
      {dataType === 'select' && (
        <Field label="Choices (one per line)">
          <textarea className="in" required value={options} onChange={(e) => setOptions(e.target.value)} />
        </Field>
      )}
      <div className="row">
        <button className="btn primary">{editing ? 'Save attribute' : 'Add attribute'}</button>
        {editing && (
          <button type="button" className="btn" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}
