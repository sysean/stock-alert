CREATE TABLE IF NOT EXISTS symbols (
  code TEXT PRIMARY KEY,
  name TEXT,
  exchange TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS watchlist (
  code TEXT PRIMARY KEY,
  added_at TEXT NOT NULL,
  note TEXT
);

CREATE TABLE IF NOT EXISTS alerts (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL,
  level REAL NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('up', 'down')),
  repeat TEXT NOT NULL CHECK (repeat IN ('once', 'rearm', 'every')),
  rearm_pct REAL NOT NULL,
  cooldown_sec INTEGER NOT NULL,
  note TEXT,
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS alert_state (
  alert_id TEXT PRIMARY KEY REFERENCES alerts(id) ON DELETE CASCADE,
  state TEXT NOT NULL CHECK (state IN ('armed', 'fired', 'disarmed', 'expired')),
  last_price REAL,
  last_fired_at TEXT,
  last_fired_price REAL
);

CREATE TABLE IF NOT EXISTS quotes (
  code TEXT PRIMARY KEY,
  price REAL NOT NULL,
  prev_close REAL,
  ts TEXT NOT NULL,
  source TEXT NOT NULL,
  fetched_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  alert_id TEXT REFERENCES alerts(id) ON DELETE SET NULL,
  code TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('fired', 'skipped', 'error', 'test')),
  price REAL,
  level REAL,
  direction TEXT CHECK (direction IN ('up', 'down')),
  ts TEXT NOT NULL,
  message TEXT
);

CREATE TABLE IF NOT EXISTS deliveries (
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  channel TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'sent', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  sent_at TEXT,
  PRIMARY KEY (event_id, channel)
);

CREATE TABLE IF NOT EXISTS kv (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
