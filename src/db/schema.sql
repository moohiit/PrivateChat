

CREATE TABLE IF NOT EXISTS users (
  id           TEXT PRIMARY KEY,            -- opaque user id (e.g. uuid)
  username     TEXT NOT NULL UNIQUE,        -- unique handle others search by
  public_key   TEXT NOT NULL,              -- ECDH P-256 public key (base64 SPKI)
  pwd_hash     TEXT NOT NULL,              -- Argon2 hash of the login secret (see auth_version)
  created_at   INTEGER NOT NULL            -- unix epoch millis
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_nocase
  ON users (username COLLATE NOCASE);

ALTER TABLE users ADD COLUMN display_name TEXT;
ALTER TABLE users ADD COLUMN avatar TEXT;       -- small base64 data URL (webp)

ALTER TABLE users ADD COLUMN auth_version INTEGER NOT NULL DEFAULT 1;

ALTER TABLE users ADD COLUMN dob TEXT;            -- YYYY-MM-DD
ALTER TABLE users ADD COLUMN gender TEXT;         -- male | female | trans | undisclosed
ALTER TABLE users ADD COLUMN show_personal INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN show_gender INTEGER;

ALTER TABLE users ADD COLUMN about TEXT;
ALTER TABLE users ADD COLUMN about_edits TEXT;


CREATE TABLE IF NOT EXISTS key_backups (
  user_id   TEXT PRIMARY KEY REFERENCES users(id),
  wrapped   TEXT NOT NULL,  -- base64 AES-GCM-wrapped PKCS8 private key
  salt      TEXT NOT NULL,  -- base64 PBKDF2 salt
  iv        TEXT NOT NULL   -- base64 AES-GCM iv
);

CREATE TABLE IF NOT EXISTS recovery_keys (
  user_id     TEXT PRIMARY KEY REFERENCES users(id),
  auth_hash   TEXT NOT NULL,     -- Argon2id hash of the recovery auth value
  wrapped     TEXT NOT NULL,     -- base64 AES-GCM-wrapped PKCS8 private key
  salt        TEXT NOT NULL,     -- base64 salt mixed into the HKDF label
  iv          TEXT NOT NULL,     -- base64 AES-GCM iv
  created_at  INTEGER NOT NULL   -- unix epoch millis
);

CREATE TABLE IF NOT EXISTS rate_limits (
  key    TEXT PRIMARY KEY,   -- SHA-256 of "<purpose>:<ip or user id>"
  count  INTEGER NOT NULL,
  reset  INTEGER NOT NULL    -- unix epoch millis when the window ends
);

CREATE TABLE IF NOT EXISTS chat_verification_challenges (
  id              TEXT PRIMARY KEY,   -- random UUID
  conversation_id TEXT NOT NULL,      -- the conversation id (HMAC of the pair)
  generated_by    TEXT NOT NULL,      -- user who generated the code
  intended_for    TEXT NOT NULL,      -- the other participant
  code_hmac       TEXT NOT NULL,      -- HMAC-SHA-256 of the code (hex), never the code
  status          TEXT NOT NULL CHECK (status IN ('PENDING','VERIFIED','EXPIRED','REVOKED','LOCKED')),
  attempts        INTEGER NOT NULL DEFAULT 0,  -- wrong entries so far
  max_attempts    INTEGER NOT NULL,
  request_id      TEXT,               -- client request id, against double submits
  expires_at      INTEGER NOT NULL,   -- unix epoch millis (UTC)
  verified_at     INTEGER,
  revoked_at      INTEGER,
  created_at      INTEGER NOT NULL,
  CHECK (generated_by <> intended_for)
);
CREATE INDEX IF NOT EXISTS cvc_direction ON chat_verification_challenges (conversation_id, generated_by, created_at);
CREATE INDEX IF NOT EXISTS cvc_intended ON chat_verification_challenges (intended_for);
CREATE INDEX IF NOT EXISTS cvc_status_expiry ON chat_verification_challenges (status, expires_at);
-- At most one waiting code per conversation and direction.
CREATE UNIQUE INDEX IF NOT EXISTS cvc_one_pending ON chat_verification_challenges (conversation_id, generated_by) WHERE status = 'PENDING';
CREATE UNIQUE INDEX IF NOT EXISTS cvc_request ON chat_verification_challenges (generated_by, request_id) WHERE request_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS chat_verification_records (
  id                TEXT PRIMARY KEY,
  conversation_id   TEXT NOT NULL,
  verifier_id       TEXT NOT NULL,    -- entered the code
  code_generator_id TEXT NOT NULL,    -- generated the code
  challenge_id      TEXT NOT NULL UNIQUE REFERENCES chat_verification_challenges(id),
  verifier_key_fp   TEXT NOT NULL,    -- SHA-256 of the verifier's public key then
  generator_key_fp  TEXT NOT NULL,    -- SHA-256 of the generator's public key then
  verified_at       INTEGER NOT NULL,
  status            TEXT NOT NULL CHECK (status IN ('VALID','RESET')),
  CHECK (verifier_id <> code_generator_id)
);
CREATE INDEX IF NOT EXISTS cvr_direction ON chat_verification_records (conversation_id, code_generator_id, verifier_id, status);
