import { hash, verify } from "@node-rs/argon2";

/**
 * Argon2id hashing for the passphrase verifier stored in Turso.
 * Server-only (native module). The passphrase travels over HTTPS and is hashed
 * here; only the hash is stored, and the hash cannot unwrap a key backup.
 *
 * Known limit: the passphrase that arrives here is the same one that wraps the
 * user's private key, and the wrapped key is stored on this server too. The
 * server does not keep the passphrase, but while handling a sign-up or login
 * it holds everything needed to unwrap the key. See SECURITY.md.
 */

const OPTS = {
  // Reasonable interactive-login cost; tune if needed.
  memoryCost: 19456, // 19 MiB
  timeCost: 2,
  parallelism: 1,
} as const;

export function hashPassword(password: string): Promise<string> {
  return hash(password, OPTS);
}

export function verifyPassword(stored: string, password: string): Promise<boolean> {
  return verify(stored, password, OPTS);
}
