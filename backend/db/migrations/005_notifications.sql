-- =====================================================================
-- 005 — In-app notifications (Phase 9)
-- Deviations from GP1 are explained in docs/schema-changes.md.
-- Runs once, inside a transaction, via db/migrate.js.
-- =====================================================================

-- GP1 Table 29 stores only who, what and whether it was read. A list of
-- notifications must be shown newest first and say "2 hours ago", so the
-- time it was created is needed. Rows from before this migration get the
-- migration time (their real time was never recorded).
ALTER TABLE notifications
    ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- Where clicking the notification takes the user, e.g. '/plans/<id>'.
-- Always a path inside the app (never an outside URL), checked here and in
-- services/notifications.js. NULL = nothing to open.
ALTER TABLE notifications
    ADD COLUMN IF NOT EXISTS link TEXT NULL;

ALTER TABLE notifications
    ADD CONSTRAINT chk_notifications_link
    CHECK (link IS NULL OR (link LIKE '/%' AND link NOT LIKE '//%' AND length(link) <= 300));

-- A name for "this one event", e.g. 'plan-due-7:<planId>'. The reminder job
-- runs every 10 minutes; the unique key makes the second run insert nothing
-- (INSERT ... ON CONFLICT DO NOTHING). NULL for notifications that may repeat.
-- A plain UNIQUE constraint treats NULLs as distinct, so those never collide.
ALTER TABLE notifications
    ADD COLUMN IF NOT EXISTS event_key VARCHAR(120) NULL;

ALTER TABLE notifications
    ADD CONSTRAINT uq_notifications_user_event UNIQUE (user_id, event_key);

-- The bell lists a user's newest notifications.
CREATE INDEX IF NOT EXISTS idx_notifications_user_created
    ON notifications (user_id, created_at DESC);
