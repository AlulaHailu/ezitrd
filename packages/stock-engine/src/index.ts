// packages/stock-engine — the only code allowed to write batch, stock_movement and stock_balance.
// Every function takes an EngineCtx whose trx comes from withTenant; wrap the whole call in withStockRetry.
export { StockError, type StockErrorCode } from './errors';
export { takeFifo, sliceCost, type FifoRow, type FifoSlice } from './fifo';
export { withStockRetry, checkPostingDate, type EngineCtx } from './ledger';
export { postPurchase, closePurchaseOrder, type PostedPurchase, type PurchasePaymentInput } from './purchase';
export { postSale, type PostedSale } from './sale';
export { dispatchTransfer, receiveTransfer, cancelTransfer, inTransitValue } from './transfer';
export { postAdjustment } from './adjustment';
export { postPurchaseReturn } from './purchase-return';
export { cancelPurchase, cancelAdjustment, cancelPurchaseReturn } from './cancel';
