-- Verification state. No plaintext email address is stored anywhere in here;
-- addresses are only ever kept as an HMAC under EMAIL_HASH_PEPPER.

CREATE TABLE guild_config (
  guild_id         TEXT PRIMARY KEY,
  verified_role_id TEXT,
  log_channel_id   TEXT
);

CREATE TABLE allowed_domains (
  guild_id TEXT NOT NULL,
  pattern  TEXT NOT NULL,        -- 'pitt.edu', 'ccac.edu', '*.edu'
  role_id  TEXT,                 -- NULL falls back to guild_config.verified_role_id
  PRIMARY KEY (guild_id, pattern)
);

CREATE TABLE pending_verifications (
  guild_id   TEXT NOT NULL,
  user_id    TEXT NOT NULL,
  email_hash TEXT NOT NULL,
  masked     TEXT NOT NULL,      -- 'a---c@pitt.edu', shown back to the user
  domain     TEXT NOT NULL,
  code_hash  TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (guild_id, user_id)
);

CREATE TABLE verified_members (
  guild_id         TEXT NOT NULL,
  email_hash       TEXT NOT NULL,
  user_id          TEXT NOT NULL,
  domain           TEXT NOT NULL,
  granted_role_id  TEXT,
  verified_at      INTEGER NOT NULL,
  PRIMARY KEY (guild_id, email_hash)
);

CREATE INDEX idx_verified_user ON verified_members (guild_id, user_id);

CREATE TABLE send_log (
  guild_id TEXT NOT NULL,
  user_id  TEXT NOT NULL,
  sent_at  INTEGER NOT NULL
);

CREATE INDEX idx_send_log ON send_log (guild_id, user_id, sent_at);
