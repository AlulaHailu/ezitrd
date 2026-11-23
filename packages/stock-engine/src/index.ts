// packages/stock-engine — the only code allowed to write batch, stock_movement and stock_balance. It also posts
// document money (payments, allocations, paid/credited totals), which must change in the same transaction (D-111).
// Every function takes an EngineCtx whose trx comes from withTenant; wrap the whole call in withStockRetry.
export { StockError, type StockErrorCode } from './errors';
export { takeFifo, sliceCost, type FifoRow, type FifoSlice } from './fifo';
export { withStockRetry, checkPostingDate, type EngineCtx } from './ledger';
export { postPurchase, closePurchaseOrder, type PostedPurchase, type PurchasePaymentInput } from './purchase';
export { postSale, type PostedSale, type SaleOptions, type CreditCheck } from './sale';
export { postSalesReturn, type PostedSalesReturn } from './sales-return';
export {
  recordPayment, allocatePayment, voidPayment, type PaymentInput, type AllocationInput, type RecordedPayment,
  type PaymentMethod, type PaymentDirection,
} from './payment';
export { partyBalance, aging, agingBucket, statement, type AgingRow, type AgingBucket, type PartyKind, type StatementLine } from './balances';
export { paymentStatus } from './settle';
export { dispatchTransfer, receiveTransfer, cancelTransfer, inTransitValue } from './transfer';
export { postAdjustment } from './adjustment';
export { postPurchaseReturn } from './purchase-return';
export { cancelPurchase, cancelAdjustment, cancelPurchaseReturn } from './cancel';
