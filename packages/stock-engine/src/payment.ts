// Payments (D-40, D-115, D-116). A payment is its own object; allocations tie it to posted documents of the
// SAME party (in: customer -> sales, out: vendor -> purchases). Whatever is not allocated stays "on account" and
// can be allocated later. A payment is never edited or deleted: it is voided (with a reason), which takes its
// allocations off the documents again. Payment money lives in the engine because document paid totals must
// change in the same transaction as the payment.
import { sql } from '@ezitrd/db';
import { D, dec, money, type Dec } from '@ezitrd/shared';
import { invalidState, notFound, StockError, validation } from './errors';
import { audit, checkPostingDate, nextNumber, type EngineCtx } from './ledger';
import { lockDocMoney, refreshDocMoney, type MoneyDoc } from './settle';

export type PaymentMethod = 'cash' | 'bank_transfer' | 'mobile_money' | 'cheque' | 'other';
export type PaymentDirection = 'in' | 'out';
/** Stored methods: 'withholding' is written only by recordWithholding (D-123). */
export type StoredPaymentMethod = PaymentMethod | 'withholding';

export interface AllocationInput {
  docId: string; // sale id (in) or purchase id (out)
  amount: string;
}

export interface PaymentInput {
  direction: PaymentDirection;
  partyId: string; // customer (in) or vendor (out)
  date: string;
  amount: string;
  method: PaymentMethod;
  reference?: string | null;
  note?: string | null;
  allocations: AllocationInput[];
}

export interface RecordedPayment {
  id: string;
  number: string;
  amount: string;
  allocated: string;
  unallocated: string;
}

const docOf = (direction: PaymentDirection): MoneyDoc => (direction === 'in' ? 'sale' : 'purchase');

/** Insert the payment row only (no allocations). Used by recordPayment and by payment at sale / purchase. */
export async function insertPayment(
  ctx: EngineCtx,
  p: Omit<PaymentInput, 'allocations' | 'method'> & {
    method: StoredPaymentMethod;
    withholding?: { base: string; ratePct: string }; // required with method 'withholding' (DB CHECK)
  },
): Promise<{ id: string; number: string }> {
  const number = await nextNumber(ctx, 'PAY');
  const row = await ctx.trx
    .insertInto('payment')
    .values({
      tenant_id: ctx.tenantId,
      number,
      direction: p.direction,
      customer_id: p.direction === 'in' ? p.partyId : null,
      vendor_id: p.direction === 'out' ? p.partyId : null,
      payment_date: p.date,
      amount: money(p.amount),
      method: p.method,
      reference: p.reference ?? null,
      note: p.note ?? null,
      withholding_base: p.withholding?.base ?? null,
      withholding_rate_pct: p.withholding?.ratePct ?? null,
      created_by: ctx.userId,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return { id: row.id, number };
}

/**
 * Validate and write allocations of `available` money from one payment. Documents are locked in id order
 * (deadlock avoidance). Each allocation must be > 0 and at most what the document still owes.
 */
async function writeAllocations(
  ctx: EngineCtx,
  paymentId: string,
  direction: PaymentDirection,
  partyId: string,
  available: Dec,
  allocations: AllocationInput[],
): Promise<Dec> {
  const doc = docOf(direction);
  const ids = allocations.map((a) => a.docId);
  if (new Set(ids).size !== ids.length) throw validation('The same document appears twice in the allocations');
  let sum = new D(0) as Dec;
  for (const a of allocations) {
    const amt = dec(a.amount);
    if (!amt.greaterThan(0) || !amt.equals(amt.toDecimalPlaces(2))) throw validation('Each allocation must be more than zero (2 decimals)', { docId: a.docId });
    sum = sum.plus(amt);
  }
  if (sum.greaterThan(available)) {
    throw validation('Allocations are more than the payment amount left', { available: money(available), allocated: money(sum) });
  }
  for (const a of [...allocations].sort((x, y) => (x.docId < y.docId ? -1 : x.docId > y.docId ? 1 : 0))) {
    const m = await lockDocMoney(ctx, doc, a.docId).catch((e: unknown) => {
      // Same answer for unknown and foreign ids (D-102).
      if (e instanceof StockError && e.code === 'NOT_FOUND') throw validation(`Unknown ${doc}`, { docId: a.docId });
      throw e;
    });
    if (m.status !== 'posted') throw validation(`Only a posted ${doc} can be paid`, { docId: a.docId });
    if (m.partyId !== partyId) throw validation(`That ${doc} belongs to another ${direction === 'in' ? 'customer' : 'vendor'}`, { docId: a.docId });
    if (dec(a.amount).greaterThan(m.outstanding)) {
      throw validation(`Allocation is more than the ${doc} still owes`, { docId: a.docId, outstanding: money(m.outstanding), amount: money(a.amount) });
    }
    await ctx.trx
      .insertInto('payment_allocation')
      .values({
        tenant_id: ctx.tenantId,
        payment_id: paymentId,
        sale_id: doc === 'sale' ? a.docId : null,
        purchase_id: doc === 'purchase' ? a.docId : null,
        amount: money(a.amount),
      })
      .execute();
    await refreshDocMoney(ctx, doc, a.docId);
  }
  return sum;
}

async function checkParty(ctx: EngineCtx, direction: PaymentDirection, partyId: string): Promise<void> {
  const table = direction === 'in' ? 'customer' : 'vendor';
  const { rows } = await sql<{ id: string }>`
    SELECT id FROM ${sql.table(table)} WHERE tenant_id = ${ctx.tenantId} AND id = ${partyId}`.execute(ctx.trx);
  if (!rows[0]) throw validation(`Unknown ${table}`, { partyId });
}

async function allocatedSoFar(ctx: EngineCtx, paymentId: string): Promise<Dec> {
  const { rows } = await sql<{ s: string }>`
    SELECT coalesce(sum(amount), 0)::text AS s FROM payment_allocation
    WHERE tenant_id = ${ctx.tenantId} AND payment_id = ${paymentId}`.execute(ctx.trx);
  return dec(rows[0]!.s);
}

export async function recordPayment(ctx: EngineCtx, input: PaymentInput): Promise<RecordedPayment> {
  const amount = dec(input.amount);
  if (!amount.greaterThan(0) || !amount.equals(amount.toDecimalPlaces(2))) throw validation('Payment amount must be more than zero (2 decimals)');
  if ((input.method as string) === 'withholding') throw validation('Record a withholding receipt from its sale or purchase');
  await checkPostingDate(ctx, input.date);
  await checkParty(ctx, input.direction, input.partyId);
  const pay = await insertPayment(ctx, input);
  const allocated = await writeAllocations(ctx, pay.id, input.direction, input.partyId, amount, input.allocations);
  const result: RecordedPayment = {
    id: pay.id,
    number: pay.number,
    amount: money(amount),
    allocated: money(allocated),
    unallocated: money(amount.minus(allocated)),
  };
  await audit(ctx, 'payment.record', 'payment', pay.id, null, {
    ...result,
    direction: input.direction,
    partyId: input.partyId,
    date: input.date,
    method: input.method,
    allocations: input.allocations,
  });
  return result;
}

/** Allocate money a posted payment still has on account. */
export async function allocatePayment(ctx: EngineCtx, paymentId: string, allocations: AllocationInput[]): Promise<RecordedPayment> {
  if (allocations.length === 0) throw validation('Nothing to allocate');
  const p = await ctx.trx
    .selectFrom('payment')
    .select(['id', 'number', 'status', 'direction', 'customer_id', 'vendor_id', 'amount'])
    .where('tenant_id', '=', ctx.tenantId)
    .where('id', '=', paymentId)
    .forUpdate()
    .executeTakeFirst();
  if (!p) throw notFound('payment', paymentId);
  if (p.status !== 'posted') throw invalidState('payment', p.status, 'posted');
  const direction = p.direction as PaymentDirection;
  const partyId = (direction === 'in' ? p.customer_id : p.vendor_id)!;
  const before = await allocatedSoFar(ctx, p.id);
  const added = await writeAllocations(ctx, p.id, direction, partyId, dec(p.amount).minus(before), allocations);
  const allocated = before.plus(added);
  const result: RecordedPayment = {
    id: p.id,
    number: p.number,
    amount: money(p.amount),
    allocated: money(allocated),
    unallocated: money(dec(p.amount).minus(allocated)),
  };
  await audit(ctx, 'payment.allocate', 'payment', p.id, { allocated: money(before) }, { allocated: result.allocated, allocations });
  return result;
}

/**
 * Void a posted payment (D-116): status 'void' with who/when/why; its allocations stay as history but stop
 * counting, so every document it paid owes that money again. Refused when the payment date is in a locked period.
 */
export async function voidPayment(ctx: EngineCtx, paymentId: string, reason: string): Promise<void> {
  const why = reason.trim();
  if (why.length === 0 || why.length > 500) throw validation('A reason (1–500 characters) is required');
  const p = await ctx.trx
    .selectFrom('payment')
    .select(['id', 'number', 'status', 'payment_date', 'amount'])
    .where('tenant_id', '=', ctx.tenantId)
    .where('id', '=', paymentId)
    .forUpdate()
    .executeTakeFirst();
  if (!p) throw notFound('payment', paymentId);
  if (p.status !== 'posted') throw invalidState('payment', p.status, 'posted');
  const { rows: lock } = await sql<{ locked: boolean }>`
    SELECT (period_locked_until IS NOT NULL AND ${p.payment_date}::date <= period_locked_until) AS locked
    FROM tenant WHERE id = ${ctx.tenantId}`.execute(ctx.trx);
  if (lock[0]?.locked) throw new StockError('DATE_NOT_ALLOWED', 'This payment is in a locked period', { date: p.payment_date, reason: 'period_locked' });

  const allocs = await ctx.trx
    .selectFrom('payment_allocation')
    .select(['sale_id', 'purchase_id'])
    .where('tenant_id', '=', ctx.tenantId)
    .where('payment_id', '=', p.id)
    .execute();
  await ctx.trx
    .updateTable('payment')
    .set({ status: 'void', voided_at: sql`now()`, voided_by: ctx.userId, void_reason: why })
    .where('tenant_id', '=', ctx.tenantId)
    .where('id', '=', p.id)
    .execute();
  const docs = allocs
    .map((a) => (a.sale_id ? { doc: 'sale' as const, id: a.sale_id } : { doc: 'purchase' as const, id: a.purchase_id! }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const d of docs) {
    await lockDocMoney(ctx, d.doc, d.id);
    await refreshDocMoney(ctx, d.doc, d.id);
  }
  await audit(ctx, 'payment.void', 'payment', p.id, { status: 'posted', number: p.number, amount: p.amount }, { status: 'void', reason: why });
}

/**
 * Payment entered together with a document (cash sale, payment at sale or purchase): one payment fully allocated
 * to that document. The caller has already validated the amount against what the document owes.
 */
export async function payDocumentNow(
  ctx: EngineCtx,
  doc: MoneyDoc,
  docId: string,
  partyId: string,
  date: string,
  p: { amount: string; method: PaymentMethod; reference?: string | null },
): Promise<string> {
  const pay = await insertPayment(ctx, { direction: doc === 'sale' ? 'in' : 'out', partyId, date, amount: p.amount, method: p.method, reference: p.reference ?? null });
  await ctx.trx
    .insertInto('payment_allocation')
    .values({
      tenant_id: ctx.tenantId,
      payment_id: pay.id,
      sale_id: doc === 'sale' ? docId : null,
      purchase_id: doc === 'purchase' ? docId : null,
      amount: money(p.amount),
    })
    .execute();
  return pay.id;
}
