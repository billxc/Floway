CREATE TABLE IF NOT EXISTS network_traces (
  id TEXT PRIMARY KEY,
  started_at INTEGER NOT NULL,
  finished_at INTEGER NOT NULL,
  total_ms INTEGER NOT NULL,
  status TEXT NOT NULL,
  method TEXT NOT NULL,
  host TEXT NOT NULL,
  path TEXT NOT NULL,
  upstream_id TEXT,
  upstream_name TEXT,
  http_status INTEGER,
  error_message TEXT,
  search_text TEXT NOT NULL,
  payload_json TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_network_traces_started_at
  ON network_traces (started_at DESC, id DESC);
