-- 0019_insight.sql  (run as ezitrd_migrator)
-- Phase 5 (Insight): reminders that fire once per condition and clear when the condition is gone (D-137),
-- read state per user, and the daily email digest (D-50, Q20 -> D-138).
--
--   1. notification.resolved_at: a reminder is an EPISODE. The job opens it when the condition becomes true and
--      sets resolved_at when it is no longer true. The dedupe key is unique only among OPEN rows, so the same
--      condition coming back later (an item out of stock again next month) opens a new episode.
--   2. notification_read: notifications with user_id NULL are shared by everyone allowed to see them; "read" must
--      be per user, so it lives here and not in notification.is_read (kept for rows addressed to one user).
--   3. notification_digest: one row per user per local day when the digest email was sent (at most once a day).
--   4. idempotency_key: the app role may DELETE, for the 24 h purge job (D-95).
SET ROLE ezitrd_migrator;

ALTER TABLE notification ADD COLUMN resolved_at timestamptz;
ALTER TABLE notification ADD COLUMN updated_at  timestamptz NOT NULL DEFAULT now();

DROP INDEX notification_dedupe;
CREATE UNIQUE INDEX notification_dedupe_open ON notification (tenant_id, dedupe_key)
  WHERE dedupe_key IS NOT NULL AND resolved_at IS NULL;
CREATE INDEX notification_open ON notification (tenant_id, created_at DESC) WHERE resolved_at IS NULL;

CREATE TABLE notification_read (
  tenant_id        uuid NOT NULL REFERENCES tenant(id),
  notification_id  uuid NOT NULL,
  user_id          uuid NOT NULL,
  read_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, notification_id, user_id),
  FOREIGN KEY (tenant_id, notification_id) REFERENCES notification (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, user_id)         REFERENCES app_user (tenant_id, id) ON DELETE CASCADE
);
SELECT apply_tenant_rls('public.notification_read');
GRANT SELECT, INSERT, DELETE ON notification_read TO ezitrd_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON notification_read TO ezitrd_platform;

CREATE TABLE notification_digest (
  tenant_id           uuid NOT NULL REFERENCES tenant(id),
  user_id             uuid NOT NULL,
  sent_on             date NOT NULL,                     -- the tenant's local date
  notification_count  int  NOT NULL CHECK (notification_count > 0),
  created_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id, sent_on),
  FOREIGN KEY (tenant_id, user_id) REFERENCES app_user (tenant_id, id) ON DELETE CASCADE
);
SELECT apply_tenant_rls('public.notification_digest');
GRANT SELECT, INSERT ON notification_digest TO ezitrd_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON notification_digest TO ezitrd_platform;

GRANT DELETE ON idempotency_key TO ezitrd_app;

-- trial_ending belongs to the Phase 6 lifecycle jobs (platform side); the tenant cannot turn it off or on, and
-- the Phase 5 job ignores it.
