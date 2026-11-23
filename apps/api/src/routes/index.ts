import type { RouteDef } from '../http/route';
import { authRoutes } from './auth';
import { categoryRoutes } from './categories';
import { importRoutes } from './import';
import { adjustmentRoutes } from './adjustments';
import { itemRoutes } from './items';
import { partyRoutes } from './parties';
import { purchaseOrderRoutes } from './purchase-orders';
import { purchaseReturnRoutes } from './purchase-returns';
import { purchaseRoutes } from './purchases';
import { settingsRoutes } from './settings';
import { stockRoutes } from './stock';
import { storeRoutes } from './stores';
import { taxRoutes } from './tax';
import { transferRoutes } from './transfers';
import { userRoutes } from './users';

/** Every API route. Tests are generated from this list (cross-tenant and role-matrix suites). */
export const ALL_ROUTES: RouteDef[] = [
  ...authRoutes,
  ...userRoutes,
  ...settingsRoutes,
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
];
