/**
 * The login secret: what the browser sends to sign in, in place of the
 * passphrase. PBKDF2-SHA256 over the passphrase, salted with the username, at
 * 600,000 iterations. The server stores only an Argon2id hash of it.
 *
 * The key that wraps the private key is derived from the passphrase separately
 * (PBKDF2 with its own random salt, see keys.ts), so holding the login secret
 * does not open the key backup: the server, which sees the login secret and
 * holds the wrapped key, would still have to guess the passphrase itself.
 *
 * Runs in the browser and on the server (Web Crypto in both). The server uses
 * it only for clients that still send a passphrase (open tabs from before this
 * change) and for the one-time upgrade of older accounts.
 */
export const LOGIN_SECRET_ITERATIONS = 600_000;

function toBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function deriveLoginSecret(passphrase: string, username: string): Promise<string> {
  const enc = new TextEncoder();
  const base = await crypto.subtle.importKey("raw", enc.encode(passphrase), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      salt: enc.encode(`privatechat/login/v2/${username.trim().toLowerCase()}`),
      iterations: LOGIN_SECRET_ITERATIONS,
    },
    base,
    256,
  );
  return toBase64Url(new Uint8Array(bits));
}
