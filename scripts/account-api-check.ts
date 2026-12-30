/**
 * Sign-in without the passphrase, the upgrade of older accounts, changing the
 * passphrase, deleting an account and the shared rate limit, through the real
 * API. Needs the Next.js app (with its database) and `wrangler dev` for the
 * account deletion. Signs up throwaway users.
 * Run: APP_URL=http://localhost:3000 npx tsx scripts/account-api-check.ts
 */
import "dotenv/config";
import { createClient } from "@libsql/client";
import { verify } from "@node-rs/argon2";
import { exportPublicKeyBase64, generateIdentityKeyPair, wrapPrivateKey } from "../src/lib/crypto/keys";
import { bytesToBase64 } from "../src/lib/crypto/encoding";
import { deriveLoginSecret } from "../src/lib/crypto/login-secret";
import { hashPassword } from "../src/lib/auth-hash";

const APP = (process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "");
const DB_URL = process.env.TURSO_DATABASE_URL;
if (!DB_URL) throw new Error("TURSO_DATABASE_URL missing");
const db = createClient({ url: DB_URL, authToken: process.env.TURSO_AUTH_TOKEN || undefined });
const run = String(Date.now()).slice(-7);
// Each request gets its own made-up address so the per-IP limits do not mix runs.
let ipCounter = 0;
const freshIp = () => `10.${run.slice(0, 2)}.${Math.floor(++ipCounter / 250)}.${ipCounter % 250}`;

let pass = 0;
let fail = 0;
const check = (name: string, ok: boolean) => {
  console.log(`${ok ? "✓" : "✗"} ${name}`);
  if (ok) pass++;
  else fail++;
};

async function call(method: string, path: string, body?: unknown, cookie?: string, ip = freshIp()) {
  const res = await fetch(`${APP}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      origin: APP,
      "x-forwarded-for": ip,
      ...(cookie ? { cookie } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const setCookie = res.headers.get("set-cookie") ?? "";
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data, cookie: setCookie.split(";")[0] };
}

async function newKeys(passphrase: string) {
  const kp = await generateIdentityKeyPair();
  const w = await wrapPrivateKey(kp.privateKey, passphrase);
  return {
    publicKey: await exportPublicKeyBase64(kp.publicKey),
    wrappedKey: { wrapped: bytesToBase64(w.wrapped), salt: bytesToBase64(w.salt), iv: bytesToBase64(w.iv) },
  };
}

async function main() {
  // 1) A new account sends only the login secret.
  const user = `acc${run}`;
  const pass1 = "first passphrase 1";
  const secret1 = await deriveLoginSecret(pass1, user);
  const signup = await call("POST", "/api/auth/signup", { username: user, loginSecret: secret1, ...(await newKeys(pass1)) });
  check("sign-up with the login secret", signup.status === 200);
  const row = (await db.execute({ sql: "SELECT pwd_hash, auth_version FROM users WHERE username = ?", args: [user] })).rows[0] as unknown as { pwd_hash: string; auth_version: number };
  check("the account is version 2", Number(row?.auth_version) === 2);
  check("the stored hash is of the login secret, not the passphrase", (await verify(row.pwd_hash, secret1)) && !(await verify(row.pwd_hash, pass1)));

  const login = await call("POST", "/api/auth/login", { username: user.toUpperCase(), loginSecret: secret1 });
  check("signs in with the login secret (any letter case)", login.status === 200 && !!login.cookie);
  check("a wrong secret is refused", (await call("POST", "/api/auth/login", { username: user, loginSecret: await deriveLoginSecret("nope nope nope", user) })).status === 401);
  check("a tab that still sends the passphrase can sign in", (await call("POST", "/api/auth/login", { username: user, password: pass1 })).status === 200);

  // 2) An account from before: hash of the passphrase, version 1.
  const old = `old${run}`;
  const oldPass = "older passphrase 2";
  const keys = await newKeys(oldPass);
  await db.execute({
    sql: "INSERT INTO users (id, username, public_key, pwd_hash, created_at, auth_version) VALUES (?, ?, ?, ?, ?, 1)",
    args: [`id-${old}`, old, keys.publicKey, await hashPassword(oldPass), Date.now()],
  });
  const oldSecret = await deriveLoginSecret(oldPass, old);
  const first = await call("POST", "/api/auth/login", { username: old, loginSecret: oldSecret });
  check("an older account asks for the passphrase once (409)", first.status === 409 && first.data.needsPassphrase === true);
  const upgraded = await call("POST", "/api/auth/login", { username: old, loginSecret: oldSecret, password: oldPass });
  check("…signs in with it", upgraded.status === 200);
  const oldRow = (await db.execute({ sql: "SELECT auth_version FROM users WHERE username = ?", args: [old] })).rows[0] as unknown as { auth_version: number };
  check("…and is upgraded to version 2", Number(oldRow.auth_version) === 2);
  check("afterwards the login secret alone is enough", (await call("POST", "/api/auth/login", { username: old, loginSecret: oldSecret })).status === 200);

  // 3) Change the passphrase.
  const pass2 = "second passphrase 3";
  const secret2 = await deriveLoginSecret(pass2, user);
  const changeWrong = await call("POST", "/api/auth/passphrase", { currentLoginSecret: secret2, loginSecret: secret2, wrappedKey: (await newKeys(pass2)).wrappedKey }, login.cookie);
  check("changing needs the current passphrase", changeWrong.status === 401);
  const change = await call("POST", "/api/auth/passphrase", { currentLoginSecret: secret1, loginSecret: secret2, wrappedKey: (await newKeys(pass2)).wrappedKey }, login.cookie);
  check("change the passphrase with login secrets", change.status === 200);
  check("the new one signs in", (await call("POST", "/api/auth/login", { username: user, loginSecret: secret2 })).status === 200);
  check("the old one does not", (await call("POST", "/api/auth/login", { username: user, loginSecret: secret1 })).status === 401);

  // 4) Delete the account.
  check("deleting needs the passphrase", (await call("DELETE", "/api/auth/account", { loginSecret: secret1 }, login.cookie)).status === 401);
  const del = await call("DELETE", "/api/auth/account", { loginSecret: secret2 }, login.cookie);
  check("delete the account", del.status === 200);
  const gone = (await db.execute({ sql: "SELECT COUNT(*) AS n FROM users WHERE username = ?", args: [user] })).rows[0] as unknown as { n: number };
  check("the account row is gone", Number(gone.n) === 0);
  check("it can no longer sign in", (await call("POST", "/api/auth/login", { username: user, loginSecret: secret2 })).status === 401);
  check("a session cookie kept from before gets no connect token", (await call("POST", "/api/connect-token", undefined, login.cookie)).status === 401);

  // 5) The rate limit holds across requests (10 sign-ins a minute per address).
  const ip = freshIp();
  let limited = false;
  for (let i = 0; i < 12; i++) {
    const r = await call("POST", "/api/auth/login", { username: old, loginSecret: oldSecret }, undefined, ip);
    if (r.status === 429) limited = true;
  }
  check("the 11th sign-in a minute from one address is refused (429)", limited);
  const counted = (await db.execute("SELECT COUNT(*) AS n FROM rate_limits")).rows[0] as unknown as { n: number };
  check("the counts live in the shared database", Number(counted.n) > 0);

  await db.execute({ sql: "DELETE FROM key_backups WHERE user_id = ?", args: [`id-${old}`] });
  await db.execute({ sql: "DELETE FROM users WHERE username = ?", args: [old] });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
