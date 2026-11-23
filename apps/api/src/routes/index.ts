import type { RouteDef } from '../http/route';
import { authRoutes } from './auth';
import { categoryRoutes } from './categories';
import { importRoutes } from './import';
import { itemRoutes } from './items';
import { partyRoutes } from './parties';
import { settingsRoutes } from './settings';
import { storeRoutes } from './stores';
import { taxRoutes } from './tax';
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
];
