import { bytesToBase64 } from "./encoding";

/**
 * Browser-side identity key management (Web Crypto). The ECDH P-256 private key
 * is generated here and used to derive per-conversation AES-GCM keys.
 *
 * The private key leaves the browser only in wrapped form: it is encrypted
 * with a key derived from the passphrase (PBKDF2 -> AES-GCM), and that wrapped
 * blob is kept in IndexedDB and also uploaded as the account's key backup,
 * next to the public key. The unwrapped key is never sent anywhere. Note that
 * the passphrase itself is sent to the server at sign-up and login, so the
 * server is trusted not to keep it; SECURITY.md covers this limit.
 */

const CURVE = "P-256";
const PBKDF2_ITERATIONS = 310_000;

export type WrappedPrivateKey = {
  wrapped: Uint8Array; // AES-GCM-wrapped PKCS8 private key
  salt: Uint8Array; // PBKDF2 salt
  iv: Uint8Array; // AES-GCM iv
};

export function generateIdentityKeyPair(): Promise<CryptoKeyPair> {
  return crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: CURVE },
    true, // extractable: required so we can wrap the private key
    ["deriveKey", "deriveBits"],
  ) as Promise<CryptoKeyPair>;
}

export async function exportPublicKeyBase64(publicKey: CryptoKey): Promise<string> {
  const spki = await crypto.subtle.exportKey("spki", publicKey);
  return bytesToBase64(new Uint8Array(spki));
}

async function deriveWrappingKey(
  passphrase: string,
  salt: Uint8Array,
): Promise<CryptoKey> {
  const baseKey = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(passphrase),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: salt as BufferSource, iterations: PBKDF2_ITERATIONS, hash: "SHA-256" },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["wrapKey", "unwrapKey"],
  );
}

export async function wrapPrivateKey(
  privateKey: CryptoKey,
  passphrase: string,
): Promise<WrappedPrivateKey> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const wrappingKey = await deriveWrappingKey(passphrase, salt);
  const wrapped = await crypto.subtle.wrapKey("pkcs8", privateKey, wrappingKey, {
    name: "AES-GCM",
    iv: iv as BufferSource,
  });
  return { wrapped: new Uint8Array(wrapped), salt, iv };
}

/**
 * Unwrap the private key with the passphrase. Throws if the passphrase is wrong
 * (AES-GCM auth tag fails), which we use to confirm the passphrase on login.
 *
 * The result is not extractable, which is what the app uses day to day. Pass
 * `extractable: true` only to wrap the key again straight away (a new
 * passphrase, a recovery code) and then drop it.
 */
export async function unwrapPrivateKey(
  data: WrappedPrivateKey,
  passphrase: string,
  { extractable = false }: { extractable?: boolean } = {},
): Promise<CryptoKey> {
  const wrappingKey = await deriveWrappingKey(passphrase, data.salt);
  return crypto.subtle.unwrapKey(
    "pkcs8",
    data.wrapped as BufferSource,
    wrappingKey,
    { name: "AES-GCM", iv: data.iv as BufferSource },
    { name: "ECDH", namedCurve: CURVE },
    extractable,
    ["deriveKey", "deriveBits"],
  );
}
