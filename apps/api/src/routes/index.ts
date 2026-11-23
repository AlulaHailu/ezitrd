import type { RouteDef } from '../http/route';
import { authRoutes } from './auth';
import { settingsRoutes } from './settings';
import { userRoutes } from './users';

/** Every API route. Tests are generated from this list (cross-tenant and role-matrix suites). */
export const ALL_ROUTES: RouteDef[] = [...authRoutes, ...userRoutes, ...settingsRoutes];
