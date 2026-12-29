import { bytesToBase64 } from "./encoding";
import type { WrappedPrivateKey } from "./keys";

/**
 * Recovery codes: the way back into an account when the passphrase is lost.
 *
 * Accounts have no email address, and the server cannot reset a passphrase
 * without losing the private key, because the key backup is locked with the
 * passphrase. So at sign-up (or later, from the dashboard) the browser makes a
 * random recovery code and locks a second copy of the private key with it.
 * The person keeps the code; with it they can set a new passphrase and keep
 * their key, their contacts' trust and their saved history.
 *
 * Two independent values come out of the code, both through HKDF-SHA256:
 *  - an "auth" value, sent to the server, which stores only its Argon2id
 *    hash and checks it before handing out the recovery copy;
 *  - the key that locks the recovery copy, which never leaves the browser.
 * HKDF outputs with different labels cannot be derived from each other, so
 * the server, which sees the auth value, still cannot open the recovery copy.
 * The code is 125 random bits, so no slow key stretching is needed.
 */

// Crockford's base32: no I, L, O or U, so the code is easy to read back.
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const GROUPS = 5;
const GROUP_LENGTH = 5;
export const RECOVERY_CODE_LENGTH = GROUPS * GROUP_LENGTH;

const SALT = new TextEncoder().encode("privatechat/recovery/v1");

/** A new code, for example "7K2QD-M9X4T-...", 25 characters in five groups. */
export function generateRecoveryCode(): string {
  // 256 is a multiple of 32, so taking each byte modulo 32 is unbiased.
  const bytes = crypto.getRandomValues(new Uint8Array(RECOVERY_CODE_LENGTH));
  const chars = [...bytes].map((b) => ALPHABET[b % 32]);
  const groups: string[] = [];
  for (let i = 0; i < GROUPS; i++) {
    groups.push(chars.slice(i * GROUP_LENGTH, (i + 1) * GROUP_LENGTH).join(""));
  }
  return groups.join("-");
}

/**
 * The code as typed, in its canonical form: upper case, no spaces or dashes,
 * and the letters people confuse with digits read as those digits. Null when
 * what is left is not a whole code.
 */
export function normalizeRecoveryCode(input: string): string | null {
  const cleaned = input
    .toUpperCase()
    .replace(/[\s-]/g, "")
    .replace(/O/g, "0")
    .replace(/[IL]/g, "1");
  if (cleaned.length !== RECOVERY_CODE_LENGTH) return null;
  for (const ch of cleaned) if (!ALPHABET.includes(ch)) return null;
  return cleaned;
}

async function baseKey(code: string): Promise<CryptoKey> {
  const canonical = normalizeRecoveryCode(code);
  if (!canonical) throw new Error("That is not a complete recovery code.");
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(canonical),
    "HKDF",
    false,
    ["deriveBits", "deriveKey"],
  );
}

/** The value the server checks (it stores only a hash of it). Base64. */
export async function recoveryAuthValue(code: string): Promise<string> {
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: SALT, info: new TextEncoder().encode("auth") },
    await baseKey(code),
    256,
  );
  return bytesToBase64(new Uint8Array(bits));
}

async function lockingKey(code: string, salt: Uint8Array): Promise<CryptoKey> {
  const base = await baseKey(code);
  // The per-copy random salt is mixed into the label, so each new recovery
  // copy is locked with a different key even for the same code.
  const info = new Uint8Array([...new TextEncoder().encode("wrap:"), ...salt]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: SALT, info },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["wrapKey", "unwrapKey"],
  );
}

/** Lock a copy of the private key with the recovery code. The key must be extractable. */
export async function wrapWithRecoveryCode(
  privateKey: CryptoKey,
  code: string,
): Promise<WrappedPrivateKey> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const wrapped = await crypto.subtle.wrapKey(
    "pkcs8",
    privateKey,
    await lockingKey(code, salt),
    { name: "AES-GCM", iv: iv as BufferSource },
  );
  return { wrapped: new Uint8Array(wrapped), salt, iv };
}

/**
 * Open the recovery copy. Extractable, because the only use is to lock it
 * again with the new passphrase. Throws if the code does not open it.
 */
export async function unwrapWithRecoveryCode(
  data: WrappedPrivateKey,
  code: string,
): Promise<CryptoKey> {
  return crypto.subtle.unwrapKey(
    "pkcs8",
    data.wrapped as BufferSource,
    await lockingKey(code, data.salt),
    { name: "AES-GCM", iv: data.iv as BufferSource },
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveKey", "deriveBits"],
  );
}
