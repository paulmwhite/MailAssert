-- Timestamps are INTEGER milliseconds since the Unix epoch (UTC).
-- Ids are prefixed text: prj_, ibx_, msg_, evt_.
-- api_keys.id is the keyId from mrt_<keyId>_<secret>.

CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  max_active_inboxes INTEGER NOT NULL DEFAULT 50,
  max_inbox_creations_per_day INTEGER NOT NULL DEFAULT 2000,
  max_messages_per_inbox INTEGER NOT NULL DEFAULT 20,
  max_message_bytes INTEGER NOT NULL DEFAULT 1048576,
  max_ttl_seconds INTEGER NOT NULL DEFAULT 86400
);

CREATE TABLE api_keys (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  key_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX api_keys_project_id ON api_keys (project_id);

CREATE TABLE inboxes (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  address TEXT NOT NULL UNIQUE,
  label TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX inboxes_project_expires_at ON inboxes (project_id, expires_at);
CREATE INDEX inboxes_project_created_at ON inboxes (project_id, created_at);
CREATE INDEX inboxes_expires_at ON inboxes (expires_at);

CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  inbox_id TEXT NOT NULL REFERENCES inboxes (id) ON DELETE CASCADE,
  project_id TEXT NOT NULL,
  dedupe_key TEXT NOT NULL,
  envelope_from TEXT NOT NULL,
  envelope_to TEXT NOT NULL,
  from_addr TEXT,
  to_addr TEXT,
  cc TEXT,
  reply_to TEXT,
  subject TEXT,
  date TEXT,
  message_id TEXT,
  text TEXT,
  html TEXT,
  links_json TEXT,
  headers_json TEXT,
  auth_results TEXT,
  size_bytes INTEGER NOT NULL,
  parse_error TEXT,
  raw_mime BLOB,
  received_at INTEGER NOT NULL,
  UNIQUE (inbox_id, dedupe_key)
);

CREATE INDEX messages_inbox_received_at ON messages (inbox_id, received_at, id);

CREATE TABLE delivery_events (
  id TEXT PRIMARY KEY,
  inbox_id TEXT NOT NULL REFERENCES inboxes (id) ON DELETE CASCADE,
  project_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (
    kind IN (
      'rejected_expired',
      'rejected_oversized',
      'rejected_quota',
      'parse_failed',
      'duplicate_ignored'
    )
  ),
  detail_json TEXT,
  size_bytes INTEGER,
  created_at INTEGER NOT NULL
);

CREATE INDEX delivery_events_inbox_created_at ON delivery_events (inbox_id, created_at);
