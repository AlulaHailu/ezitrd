import type { RouteDef } from '../http/route';
import { authRoutes } from './auth';
import { categoryRoutes } from './categories';
import { exportRoutes } from './export';
import { importRoutes } from './import';
import { insightRoutes } from './insight';
import { adjustmentRoutes } from './adjustments';
import { itemRoutes } from './items';
import { partyRoutes } from './parties';
import { purchaseOrderRoutes } from './purchase-orders';
import { purchaseReturnRoutes } from './purchase-returns';
import { paymentRoutes } from './payments';
import { purchaseRoutes } from './purchases';
import { receivableRoutes } from './receivables';
import { saleRoutes } from './sales';
import { salesReturnRoutes } from './sales-returns';
import { settingsRoutes } from './settings';
import { stockRoutes } from './stock';
import { storeRoutes } from './stores';
import { supportRoutes } from './support';
import { taxRoutes } from './tax';
import { transferRoutes } from './transfers';
import { userRoutes } from './users';
import { withholdingRoutes } from './withholding';

/** Every API route. Tests are generated from this list (cross-tenant and role-matrix suites). */
export const ALL_ROUTES: RouteDef[] = [
  ...authRoutes,
  ...userRoutes,
  ...settingsRoutes,
  ...exportRoutes,
  ...supportRoutes,
  ...storeRoutes,
  ...categoryRoutes,
  ...itemRoutes,
  ...partyRoutes,
  ...taxRoutes,
  ...importRoutes,
  ...purchaseOrderRoutes,
  ...purchaseRoutes,
  ...transferRoutes,
  ...adjustmentRoutes,
  ...purchaseReturnRoutes,
  ...stockRoutes,
  ...saleRoutes,
  ...salesReturnRoutes,
  ...paymentRoutes,
  ...receivableRoutes,
  ...withholdingRoutes,
  ...insightRoutes,
];
