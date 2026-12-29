-- PrivateChat account registry (Turso / libSQL).
-- The only SQL database. It holds accounts (username, public key, passphrase
-- hash, profile) and encrypted key backups. Never message content, and never
-- an unwrapped private key.

CREATE TABLE IF NOT EXISTS users (
  id           TEXT PRIMARY KEY,            -- opaque user id (e.g. uuid)
  username     TEXT NOT NULL UNIQUE,        -- unique handle others search by
  public_key   TEXT NOT NULL,              -- ECDH P-256 public key (base64 SPKI)
  pwd_hash     TEXT NOT NULL,              -- Argon2 hash of the passphrase
  created_at   INTEGER NOT NULL            -- unix epoch millis
);

-- Case-insensitive uniqueness/lookup on username.
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_nocase
  ON users (username COLLATE NOCASE);

-- Public profile fields (optional). Like username/public_key these are public
-- identity data shown to peers — never message content. SQLite has no
-- "ADD COLUMN IF NOT EXISTS"; the migrator ignores duplicate-column errors.
ALTER TABLE users ADD COLUMN display_name TEXT;
ALTER TABLE users ADD COLUMN avatar TEXT;       -- small base64 data URL (webp)

-- Encrypted key backup: the private key, wrapped client-side with a
-- PBKDF2(passphrase)->AES-GCM key, so another device can restore it. Only this
-- ciphertext is stored; the passphrase is not. The passphrase does pass through
-- the server at sign-up and login (to be hashed), so the server is trusted not
-- to keep it. Security rests on the passphrase: a strong one is essential
-- because this ciphertext is server-held and can be guessed against offline.
CREATE TABLE IF NOT EXISTS key_backups (
  user_id   TEXT PRIMARY KEY REFERENCES users(id),
  wrapped   TEXT NOT NULL,  -- base64 AES-GCM-wrapped PKCS8 private key
  salt      TEXT NOT NULL,  -- base64 PBKDF2 salt
  iv        TEXT NOT NULL   -- base64 AES-GCM iv
);

-- Recovery copy of the private key, for a forgotten passphrase. The browser
-- locks it with a key derived from the account's recovery code (HKDF label
-- "wrap"); the server never sees that key. It also derives an "auth" value
-- from the code (HKDF label "auth") and the server keeps only its Argon2id
-- hash, which it checks before handing the copy out. See
-- src/lib/crypto/recovery.ts. The routes also create this table on first use.
CREATE TABLE IF NOT EXISTS recovery_keys (
  user_id     TEXT PRIMARY KEY REFERENCES users(id),
  auth_hash   TEXT NOT NULL,     -- Argon2id hash of the recovery auth value
  wrapped     TEXT NOT NULL,     -- base64 AES-GCM-wrapped PKCS8 private key
  salt        TEXT NOT NULL,     -- base64 salt mixed into the HKDF label
  iv          TEXT NOT NULL,     -- base64 AES-GCM iv
  created_at  INTEGER NOT NULL   -- unix epoch millis
);
