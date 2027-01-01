-- PrivateChat account registry (Turso / libSQL).
-- The only SQL database. It holds accounts (username, public key, passphrase
-- hash, profile) and encrypted key backups. Never message content, and never
-- an unwrapped private key.

CREATE TABLE IF NOT EXISTS users (
  id           TEXT PRIMARY KEY,            -- opaque user id (e.g. uuid)
  username     TEXT NOT NULL UNIQUE,        -- unique handle others search by
  public_key   TEXT NOT NULL,              -- ECDH P-256 public key (base64 SPKI)
  pwd_hash     TEXT NOT NULL,              -- Argon2 hash of the login secret (see auth_version)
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

-- What pwd_hash hashes: 1 = the passphrase (accounts from before the login
-- secret, upgraded at their next sign-in); 2 = the login secret derived in the
-- browser (src/lib/crypto/login-secret.ts), so the passphrase never reaches the
-- server. The app also adds this column on first use.
ALTER TABLE users ADD COLUMN auth_version INTEGER NOT NULL DEFAULT 1;

-- Personal details, optional. Each is shown to others only while its switch
-- is on: show_personal for the date of birth, show_gender for the gender
-- (NULL on accounts from before it was separate: it then follows
-- show_personal). Otherwise only the account itself reads them. The app also adds these
-- columns on first use (src/lib/users.ts).
ALTER TABLE users ADD COLUMN dob TEXT;            -- YYYY-MM-DD
ALTER TABLE users ADD COLUMN gender TEXT;         -- male | female | trans | undisclosed
ALTER TABLE users ADD COLUMN show_personal INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN show_gender INTEGER;

-- About: a short text everyone signed in can read, changed at most 3 times in
-- any 24 hours (about_edits is the JSON list of the times it changed).
ALTER TABLE users ADD COLUMN about TEXT;
ALTER TABLE users ADD COLUMN about_edits TEXT;

-- Encrypted key backup: the private key, wrapped client-side with a
-- PBKDF2(passphrase)->AES-GCM key, so another device can restore it. Only this
-- ciphertext is stored; the passphrase is not, and (for version 2 accounts) it
-- never reaches the server. Security rests on the passphrase: a strong one is
-- essential because this ciphertext is server-held and can be guessed against
-- offline.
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

-- Shared rate-limit windows (src/lib/rate-limit.ts): one row per hashed key.
-- Created on first use too.
CREATE TABLE IF NOT EXISTS rate_limits (
  key    TEXT PRIMARY KEY,   -- SHA-256 of "<purpose>:<ip or user id>"
  count  INTEGER NOT NULL,
  reset  INTEGER NOT NULL    -- unix epoch millis when the window ends
);
