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

// An Argon2id hash of random bytes that were thrown away, made with OPTS. No
// passphrase matches it. It exists so a sign-in for a name that has no account
// costs the same work as one that has.
const NO_ACCOUNT_HASH =
  "$argon2id$v=19$m=19456,t=2,p=1$i25dfD5tvGl+Kq2rZlAQfw$qL1/ZS40v0CQ3irA6Lcwj9cVfP6Clnb32CtjUGLMsCU";

/**
 * Check a sign-in. With no account (`stored` undefined) the same amount of
 * hashing is done before answering no, so the response time does not tell a
 * caller whether the username exists.
 */
export async function verifyLogin(
  stored: string | undefined,
  password: string,
): Promise<boolean> {
  if (stored) return verify(stored, password, OPTS);
  await verify(NO_ACCOUNT_HASH, password, OPTS).catch(() => false);
  return false;
}

/** The same check for a recovery code's auth value. */
export const verifySecret = verifyLogin;
