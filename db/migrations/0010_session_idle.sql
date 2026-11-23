-- 0010_session_idle.sql  (run as ezitrd_migrator)
-- D-83 idle timeout (15 minutes without user activity -> signed out, enforced on the server).
--   A "session" is one refresh family (user_session.family_id). Each refresh rotates to a new row of the
--   same family; the live row is the one with revoked_at IS NULL. The access token carries the family id
--   as `sid`, and every signed-in request checks the live row's last_activity_at.
--   On rotation the new row copies last_activity_at from the old one: a refresh is not activity.
SET ROLE ezitrd_migrator;

ALTER TABLE user_session ADD COLUMN last_activity_at timestamptz NOT NULL DEFAULT now();

-- The per-request lookup: live row of a family.
CREATE INDEX user_session_live_family ON user_session (tenant_id, family_id) WHERE revoked_at IS NULL;
