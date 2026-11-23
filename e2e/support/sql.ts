// Direct database access for browser tests that must make "time pass" on the server, the same way the API
// idle tests do (move user_session.last_activity_at back). Platform role, test database only.
import { createPlatformDb, sql, type PlatformDb } from '../../packages/db/src/index';
import { state } from './helpers';

let db: PlatformDb | null = null;
const conn = () => (db ??= createPlatformDb({ database: state().database, max: 1 }));

/** Pretend `minutes` passed since every live session of this user last did something. */
export async function ageSessions(subdomain: string, email: string, minutes: number): Promise<void> {
  await sql`UPDATE user_session s SET last_activity_at = last_activity_at - make_interval(secs => ${minutes * 60})
            FROM app_user u JOIN tenant t ON t.id = u.tenant_id
            WHERE s.tenant_id = u.tenant_id AND s.user_id = u.id AND t.subdomain = ${subdomain}
              AND u.email = ${email} AND s.revoked_at IS NULL`.execute(conn());
}

export async function closeSql(): Promise<void> {
  await db?.destroy();
  db = null;
}
