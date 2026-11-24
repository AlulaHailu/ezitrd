// Tax lines (D-42, D-114). Only used when tenant.tax_enabled = true; rates come from the tenant's tax_rate rows
// and are COPIED into document_tax_line at posting, so editing a rate later never changes history.
//
// Rule: one tax per rate on the summed base of the lines carrying that rate (round half-up to cents), then split
// back to the lines by largest remainder (weights = line net amounts), so line taxes always add up exactly to the
// document tax. Tax is added on top of the typed price (prices exclude tax).
// Withholding is refused on lines until Q12 (who withholds, thresholds, certificates) is answered.
import { allocate, D, dec, money, round2, type Dec } from '@ezitrd/shared';
import { validation } from './errors';
import type { EngineCtx } from './ledger';

export type TaxDocType = 'sale' | 'purchase' | 'sales_return' | 'purchase_return';

export interface TaxableLine {
  key: string; // line id
  net: Dec; // amount after discount, before tax
  taxRateId: string | null;
}

export interface TaxResult {
  enabled: boolean;
  perLine: Map<string, Dec>; // tax per line key (0 when none)
  total: Dec;
  groups: { taxRateId: string; kind: 'vat' | 'other'; ratePct: string; base: Dec; tax: Dec }[];
}

export async function taxEnabled(ctx: EngineCtx): Promise<boolean> {
  const t = await ctx.trx.selectFrom('tenant').select('tax_enabled').where('id', '=', ctx.tenantId).executeTakeFirstOrThrow();
  return t.tax_enabled;
}

/**
 * copiedRates: for a sales return, the rates copied on the original sale (rate id -> pct). The credit note then
 * mirrors the sale: same rates even if the tenant edited them or switched tax off since.
 */
export async function computeTax(
  ctx: EngineCtx,
  lines: TaxableLine[],
  copiedRates?: Map<string, string>,
): Promise<TaxResult> {
  const perLine = new Map<string, Dec>(lines.map((l) => [l.key, new D(0) as Dec]));
  const ratePctOverride = copiedRates;
  const enabled = copiedRates ? copiedRates.size > 0 : await taxEnabled(ctx);
  const rateIds = [...new Set(lines.map((l) => l.taxRateId).filter((x): x is string => x !== null))].sort();
  if (!enabled || rateIds.length === 0) return { enabled, perLine, total: new D(0), groups: [] };

  const rates = await ctx.trx
    .selectFrom('tax_rate')
    .select(['id', 'kind', 'name', 'rate_pct', 'is_active'])
    .where('tenant_id', '=', ctx.tenantId)
    .where('id', 'in', rateIds)
    .execute();
  const byId = new Map(rates.map((r) => [r.id, r]));
  const groups: TaxResult['groups'] = [];
  let total = new D(0) as Dec;
  for (const id of rateIds) {
    const r = byId.get(id);
    if (!r) throw validation('Tax rate not found', { taxRateId: id });
    if (r.kind === 'withholding') throw validation('Withholding tax on lines is not supported yet', { taxRateId: id });
    const pct = ratePctOverride?.get(id) ?? r.rate_pct;
    if (!ratePctOverride?.has(id) && !r.is_active) throw validation(`Tax rate "${r.name}" is inactive`, { taxRateId: id });
    const mine = lines.filter((l) => l.taxRateId === id);
    const base = mine.reduce((s, l) => s.plus(l.net), new D(0) as Dec);
    const tax = round2(base.times(pct).dividedBy(100));
    // allocate() needs non-negative weights; nets are >= 0. All-zero nets: put everything on the first line.
    const weights = base.isZero() ? mine.map((_, i) => (i === 0 ? '1' : '0')) : mine.map((l) => l.net.toString());
    const parts = allocate(money(tax), weights);
    mine.forEach((l, i) => perLine.set(l.key, dec(parts[i]!)));
    groups.push({ taxRateId: id, kind: r.kind as 'vat' | 'other', ratePct: pct, base, tax });
    total = total.plus(tax);
  }
  return { enabled, perLine, total, groups };
}

export async function writeTaxLines(ctx: EngineCtx, docType: TaxDocType, docId: string, groups: TaxResult['groups']): Promise<void> {
  for (const g of groups) {
    await ctx.trx
      .insertInto('document_tax_line')
      .values({
        tenant_id: ctx.tenantId,
        doc_type: docType,
        doc_id: docId,
        tax_rate_id: g.taxRateId,
        kind: g.kind,
        rate_pct: g.ratePct,
        base_amount: money(g.base),
        tax_amount: money(g.tax),
      })
      .execute();
  }
}
