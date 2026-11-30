CREATE TABLE IF NOT EXISTS lab_guard (id INTEGER PRIMARY KEY, checkpoint INTEGER NOT NULL);
INSERT OR IGNORE INTO lab_guard VALUES (1, 0);

CREATE TABLE IF NOT EXISTS lab_outbox (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    event_id TEXT NOT NULL UNIQUE,
    event_type TEXT NOT NULL,
    isu INTEGER NOT NULL,
    occurred_at TEXT NOT NULL,
    admin_id INTEGER NOT NULL,
    admin_name TEXT NOT NULL,
    source TEXT NOT NULL,
    job_id TEXT,
    description TEXT NOT NULL,
    delivered INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS lab_outbox_isu ON lab_outbox (isu, seq DESC);
CREATE INDEX IF NOT EXISTS lab_outbox_pending ON lab_outbox (seq) WHERE delivered = 0;

CREATE TABLE IF NOT EXISTS lab_import (
    job_id TEXT PRIMARY KEY,
    owner INTEGER NOT NULL,
    boundary INTEGER NOT NULL,
    priority INTEGER NOT NULL,
    added INTEGER,
    updated INTEGER,
    skipped INTEGER,
    conflicts TEXT
);
